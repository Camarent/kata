import { describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import { LEVEL_ROUTE, seedSetups } from "./routeSetups";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings } from "../src/localModel";
import { type RelayDeps, startRelayLoop } from "../src/relayLoop";
import { SETTINGS_KEYS, SettingsStore } from "../src/settingsStore";
import type { EngineName, NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";
import type { Session } from "../src/types";

const CORE = "http://core.test";
const CLOUD_BASE = "https://cloud.test/v1";
const SESSION: Session = { baseUrl: CORE };
const LEASE = "2026-12-09T10:00:00+00:00";
const CALLS = 8;
/** Microtask turns one engine call stays in flight, long enough for the other lanes to start their call. */
const HOLD_TURNS = 50;
/** A user text that makes the fake local server answer with a failure. */
const FAIL_MARK = "fail-me";
/** The stored engine order key; "cloud" answers every call from the cloud first. */
const ENGINE_ORDER_KEY = "engineOrder";
/** The id of the queued call whose user text carries FAIL_MARK. */
const FAILING_ID = 4;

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

/** Counts the engine chat calls in flight at once and the most that were in flight together. */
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

/** A neutral request for a target; the user text can carry FAIL_MARK. */
function neutral(target: EngineName, user: string): NeutralRequest {
  return { v: 2, target, task_class: "test", system: "system", user, images: [], temperature: null, max_tokens: 10 };
}

interface QueuedCall {
  id: number;
  target: EngineName;
  request: string;
}

/** CALLS calls for one target; the call with FAILING_ID carries the failing user text. */
function queuedCalls(target: EngineName): QueuedCall[] {
  return Array.from({ length: CALLS }, (_, index) => {
    const id = index + 1;
    const user = id === FAILING_ID ? FAIL_MARK : "hello";
    return { id, target, request: JSON.stringify(neutral(target, user)) };
  });
}

/**
 * Fake core: GET /relay/next answers the oldest queued call aimed at a requested target (204 when none);
 * every POST answers 204 and is recorded as its call id and its last path part (result or fail).
 */
function fakeCore(queue: QueuedCall[]) {
  const pending = [...queue];
  const posted: Array<{ id: number; action: string }> = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const parsed = new URL(String(input));
    if (init?.method === "POST") {
      const [, , id, action] = parsed.pathname.split("/");
      posted.push({ id: Number(id), action: action ?? "" });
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
 * Fake engine fetch: the local server lists one model and answers chat; the cloud base answers chat.
 * Chat calls to the metered host are counted and held for HOLD_TURNS microtasks before they answer.
 * With failLocal every local chat call answers 500, so an automatic order falls through to the cloud.
 */
function engineFetch(
  counter: ReturnType<typeof meter>,
  peakOf: EngineName,
  failLocal: boolean,
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const url = String(input);
    if (url.endsWith("/v1/models")) return Response.json({ data: [{ id: "local-model" }] });
    const body = typeof init?.body === "string" ? init.body : "";
    const isCloud = url.startsWith(CLOUD_BASE);
    const metered = isCloud === (peakOf === "cloud");
    if (metered) counter.enter();
    try {
      for (let turn = 0; turn < HOLD_TURNS; turn += 1) await Promise.resolve();
      if (body.includes(FAIL_MARK) || (failLocal && !isCloud)) return new Response("error", { status: 500 });
      return Response.json({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
    } finally {
      if (metered) counter.leave();
    }
  };
}

interface RunOptions {
  target: EngineName;
  /** The stored localConcurrency value; absent when the setting is not stored. */
  setting?: unknown;
  cloudKey?: boolean;
  /** The saved engine order; absent when the order is not stored (automatic). */
  order?: string;
  /** Which host's chat calls the peak counts; defaults to the local host. */
  peakOf?: EngineName;
  /** Every local chat call fails, so the engine chooser falls through to the cloud. */
  failLocal?: boolean;
}

/** Runs the relay loop until every queued call is posted; returns the posts and the peak of engine calls. */
async function run(options: RunOptions) {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
  if (options.setting !== undefined) await storage.set({ [SETTINGS_KEYS.localConcurrency]: options.setting });
  if (options.order !== undefined) await storage.set({ [ENGINE_ORDER_KEY]: options.order });
  if (options.cloudKey ?? false) {
    await seedSetups(storage, "cloud-model", CLOUD_BASE);
  }
  const core = fakeCore(queuedCalls(options.target));
  const counter = meter();
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  const deps: RelayDeps = {
    signedInSession: async () => (core.pendingCount() === 0 ? null : SESSION),
    relayFor: (baseUrl) => relayApi(new CoreClient({ baseUrl, auth, timeoutMs: 1000, fetchImpl: core.fetchImpl })),
    engine: {
      fetch: engineFetch(counter, options.peakOf ?? "local", options.failLocal ?? false),
      storage,
      permissions: { contains: async () => true },
      clock: { now: () => 1000 },
      cache: { model: {} },
    },
  };
  const loop = startRelayLoop(deps, 1, () => undefined, () => new SettingsStore(storage).localConcurrency());
  await vi.waitFor(() => expect(core.posted).toHaveLength(CALLS), { timeout: 5000 });
  loop.stop();
  return { posted: core.posted, peak: counter.peak };
}

describe("startRelayLoop answers local calls in parallel", () => {
  it("peaks at three local calls in flight by default", async () => {
    // Act
    const result = await run({ target: "local" });
    // Assert
    expect(result.peak).toBe(3);
  });

  it("peaks at four when the setting is nine, because the setting is clamped to the cap", async () => {
    // Act
    const result = await run({ target: "local", setting: 9 });
    // Assert
    expect(result.peak).toBe(4);
  });

  it("answers one local call at a time when the setting is one", async () => {
    // Act
    const result = await run({ target: "local", setting: 1 });
    // Assert
    expect(result.peak).toBe(1);
  });

  it("peaks at four cloud calls in flight in a cloud-only run", async () => {
    // Act
    const result = await run({ target: "cloud", cloudKey: true, peakOf: "cloud" });
    // Assert
    expect(result.peak).toBe(4);
  });

  it("peaks at four cloud calls in flight when the order is cloud first, even for local-target calls", async () => {
    // Act
    const result = await run({ target: "local", cloudKey: true, order: "cloud", peakOf: "cloud" });
    // Assert
    expect(result.peak).toBe(4);
  });

  it("peaks at four cloud calls in flight when the order is automatic and four local calls fall through to it", async () => {
    // Act
    const result = await run({ target: "local", setting: 4, cloudKey: true, failLocal: true, peakOf: "cloud" });
    // Assert
    expect(result.posted).toHaveLength(CALLS);
    expect(result.peak).toBe(4);
  });

  it("answers every other call when one call fails, each call once", async () => {
    // Act
    const result = await run({ target: "local" });
    // Assert
    const ids = result.posted.map((post) => post.id).sort((a, b) => a - b);
    expect(ids).toEqual(Array.from({ length: CALLS }, (_, index) => index + 1));
    expect(result.posted.filter((post) => post.action === "fail").map((post) => post.id)).toEqual([FAILING_ID]);
  });
});
