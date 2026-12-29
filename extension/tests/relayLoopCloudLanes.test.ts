import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import { LEVEL_ROUTE, seedSetups } from "./routeSetups";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings } from "../src/localModel";
import { type RelayDeps, startRelayLoop } from "../src/relayLoop";
import type { EngineName, NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";
import type { Session } from "../src/types";

const CORE = "http://core.test";
const CLOUD_BASE = "https://cloud.test/v1";
const SESSION: Session = { baseUrl: CORE };
const LEASE = "2026-12-09T10:00:00+00:00";
/** Six cloud calls: more than the limit, so a fifth one would show as a fifth call in flight. */
const CALLS = 6;
/** Microtask turns one cloud call stays in flight, long enough for the other lanes to start theirs. */
const HOLD_TURNS = 50;
/** The stored engine order key; "cloud" answers every call from the cloud first. */
const ENGINE_ORDER_KEY = "engineOrder";

/** In-memory storage. */
function memoryArea(): StorageArea {
  const data = new Map<string, unknown>();
  return {
    async get(key) {
      const value = data.get(key);
      return value === undefined ? {} : { [key]: value };
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    },
    async remove(key) {
      data.delete(key);
    },
  };
}

/** Counts the cloud chat calls in flight at once and the most that were in flight together. */
function meter() {
  let active = 0;
  let peak = 0;
  return {
    get peak(): number {
      return peak;
    },
    enter(): void {
      active += 1;
      peak = Math.max(peak, active);
    },
    leave(): void {
      active -= 1;
    },
  };
}

/** A neutral request for a target. */
function neutral(target: EngineName, user: string): NeutralRequest {
  return { v: 2, target, task_class: "test", system: "system", user, images: [], temperature: null, max_tokens: 10 };
}

interface QueuedCall {
  id: number;
  target: EngineName;
  request: string;
}

/** `count` calls aimed at one target, ids from `firstId`. */
function queuedCalls(count: number, target: EngineName, firstId = 1): QueuedCall[] {
  return Array.from({ length: count }, (_, index) => {
    const id = firstId + index;
    return { id, target, request: JSON.stringify(neutral(target, "hello")) };
  });
}

/**
 * Fake core: GET /relay/next answers the oldest queued call aimed at a requested target (204 when none);
 * every POST answers 204 and is recorded by call id.
 */
function fakeCore(queue: QueuedCall[]) {
  const pending = [...queue];
  const posted: number[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const parsed = new URL(String(input));
    if (init?.method === "POST") {
      const [, , id] = parsed.pathname.split("/");
      posted.push(Number(id));
      return new Response(null, { status: 204 });
    }
    const wanted = parsed.searchParams.getAll("target");
    const index = pending.findIndex((call) => wanted.includes(call.target));
    const call = index === -1 ? undefined : pending.splice(index, 1)[0];
    if (call === undefined) return new Response(null, { status: 204 });
    return Response.json({ id: call.id, lease_expires_at: LEASE, request: call.request, route: LEVEL_ROUTE });
  });
  return { fetchImpl, posted, pendingCount: () => pending.length };
}

/**
 * Fake engine fetch: the local server lists one model and answers chat with a failure when failLocal;
 * cloud chat calls are counted and held for HOLD_TURNS microtasks before they answer.
 */
function engineFetch(counter: ReturnType<typeof meter>, failLocal: boolean) {
  return async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "local-model" }] });
    const isCloud = url.startsWith(CLOUD_BASE);
    if (!isCloud) return failLocal ? new Response("error", { status: 500 }) : Response.json({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
    counter.enter();
    try {
      for (let turn = 0; turn < HOLD_TURNS; turn += 1) await Promise.resolve();
      return Response.json({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
    } finally {
      counter.leave();
    }
  };
}

interface RunOptions {
  queue: QueuedCall[];
  /** The saved engine order; absent when the order is not stored (automatic). */
  order?: string;
  /** Every local chat call fails, so a local-target call falls through to the cloud. */
  failLocal?: boolean;
  /** How many calls the core must have posted before the run ends. */
  expectedPosts: number;
}

/** Runs the relay loop until the expected calls are posted; returns the posts and the cloud peak. */
async function run(options: RunOptions) {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
  if (options.order !== undefined) await storage.set({ [ENGINE_ORDER_KEY]: options.order });
  await seedSetups(storage, "cloud-model", CLOUD_BASE);
  const core = fakeCore(options.queue);
  const counter = meter();
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  const deps: RelayDeps = {
    signedInSession: async () => (core.pendingCount() === 0 ? null : SESSION),
    relayFor: (baseUrl) => relayApi(new CoreClient({ baseUrl, auth, timeoutMs: 1000, fetchImpl: core.fetchImpl })),
    engine: {
      fetch: engineFetch(counter, options.failLocal ?? false),
      storage,
      permissions: { contains: async () => true },
      clock: { now: () => 1000 },
      cache: { model: {} },
    },
  };
  const loop = startRelayLoop(deps, 1, () => undefined, async () => 3);
  await vi.waitFor(() => expect(core.posted).toHaveLength(options.expectedPosts), { timeout: 5000 });
  loop.stop();
  return { posted: core.posted, peak: counter.peak };
}

describe("startRelayLoop shares the cloud limit over its lanes", () => {
  it("runs four of six cloud calls at once and never a fifth", async () => {
    // Act
    const result = await run({ queue: queuedCalls(CALLS, "cloud"), expectedPosts: CALLS });
    // Assert
    expect(result.posted).toHaveLength(CALLS);
    expect(result.peak).toBe(4);
  });

  it("the cloud order runs four calls at once", async () => {
    // Act
    const result = await run({ queue: queuedCalls(CALLS, "local"), order: "cloud", expectedPosts: CALLS });
    // Assert
    expect(result.peak).toBe(4);
  });

  it("a local call that falls to the cloud shares the limit", async () => {
    // Act: four cloud-target calls and four local-target calls that all fall through to the cloud.
    const queue = [...queuedCalls(4, "cloud"), ...queuedCalls(4, "local", 5)];
    const result = await run({ queue, failLocal: true, expectedPosts: queue.length });
    // Assert
    expect(result.posted).toHaveLength(queue.length);
    expect(result.peak).toBe(4);
  });
});

describe("stop ends every lane", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stop ends all lanes", async () => {
    // Arrange: an empty queue, so every lane polls and waits its pollMs.
    vi.useFakeTimers();
    const storage = memoryArea();
    await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
    const core = fakeCore([]);
    const auth = { accessToken: async () => "tok-user", refresh: async () => null };
    const deps: RelayDeps = {
      signedInSession: async () => SESSION,
      relayFor: (baseUrl) => relayApi(new CoreClient({ baseUrl, auth, timeoutMs: 1000, fetchImpl: core.fetchImpl })),
      engine: {
        fetch: engineFetch(meter(), false),
        storage,
        permissions: { contains: async () => true },
        clock: { now: () => 1000 },
        cache: { model: {} },
      },
    };
    const loop = startRelayLoop(deps, 3000, () => undefined, async () => 3);
    await vi.advanceTimersByTimeAsync(0);
    const polledBeforeStop = core.fetchImpl.mock.calls.length;
    // Act: without a stop, the lanes poll again after pollMs.
    await vi.advanceTimersByTimeAsync(3000);
    expect(core.fetchImpl.mock.calls.length).toBeGreaterThan(polledBeforeStop);
    loop.stop();
    const polledAtStop = core.fetchImpl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(9000);
    // Assert
    expect(core.fetchImpl.mock.calls.length).toBe(polledAtStop);
    expect(loop.isRunning()).toBe(false);
  });
});
