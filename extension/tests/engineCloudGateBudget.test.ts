import { describe, expect, it } from "vitest";
import { runEngine, type EngineDeps, type EngineOutcome } from "../src/engine";
import { leasedCall, seedSetups, SETUP_ID } from "./routeSetups";
import { LOCAL_MODEL_TIMEOUT_MS, RELAY_ANSWER_BUDGET_MS } from "../src/config";
import { answeredByStorageKey } from "../src/answeredBy";
import { saveLevel, saveSetup } from "../src/cloudSetups";
import type { RelayRoute } from "../src/coreClientRelay";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  saveLocalModelSettings,
} from "../src/localModel";
import type { NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";

const CLOUD_BASE = "https://cloud.test/v1";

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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function chatOk(): Response {
  return json({
    choices: [{ message: { content: "answer" } }],
    usage: { prompt_tokens: 3, completion_tokens: 4 },
  });
}

function request(): NeutralRequest {
  return {
    v: 2,
    target: "local",
    task_class: "test",
    system: "system",
    user: "hello",
    images: [],
    temperature: null,
    max_tokens: 10,
  };
}

interface Fake {
  deps: EngineDeps;
  /** Clock readings at the end of each cloud fetch, in call order. */
  cloudFetchEnds: number[];
  /** Each cloud fetch advances the fake clock by this many milliseconds before answering. */
  cloudCostMs: number;
  /** Each local chat call advances the fake clock by this many milliseconds before answering. */
  localCostMs: number;
  /** Moves the fake clock without a fetch, as time spent waiting does. */
  advanceMs(ms: number): void;
}

/** A serialising gate, same shape as the one startRelayLoop builds. */
function serialGate(): <T>(run: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(run: () => Promise<T>): Promise<T> => {
    const next = tail.then(run, run);
    tail = next.catch(() => undefined);
    return next;
  };
}

/** Fake clock and fake host: local server is down, cloud host answers after cloudCostMs on the clock. */
async function fake(options: {
  localUp: boolean;
  cloudCostMs: number;
  localCostMs: number;
}): Promise<Fake> {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
  await seedSetups(storage, "cloud-model", CLOUD_BASE);
  let clockMs = 0;
  const cloudFetchEnds: number[] = [];
  const fake: Fake = {
    cloudFetchEnds,
    cloudCostMs: options.cloudCostMs,
    localCostMs: options.localCostMs,
    advanceMs: (ms) => {
      clockMs += ms;
    },
    deps: {
      fetch: async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.endsWith("/v1/models")) {
          return options.localUp
            ? json({ data: [{ id: "kata-l" }] })
            : new Response("down", { status: 503 });
        }
        if (url.startsWith(CLOUD_BASE)) {
          clockMs += fake.cloudCostMs;
          cloudFetchEnds.push(clockMs);
          return chatOk();
        }
        // The local model answers only after localCostMs on the clock: a slow answer, not a dropped connection.
        clockMs += fake.localCostMs;
        return new Response("slow", { status: 504 });
      },
      storage,
      permissions: { contains: () => Promise.resolve(true) },
      clock: { now: () => clockMs },
      cache: { model: {} },
      cloudGate: serialGate(),
    },
  };
  return fake;
}

describe("runEngine cloud gate and relay answer budget", () => {
  it("answers three queued local-target calls from the cloud, each inside the budget", async () => {
    const world = await fake({
      localUp: false,
      cloudCostMs: 35000,
      localCostMs: 0,
    });
    const outcomes = await Promise.all([
      runEngine(request(), world.deps, leasedCall(request())),
      runEngine(request(), world.deps, leasedCall(request())),
      runEngine(request(), world.deps, leasedCall(request())),
    ]);
    expect(outcomes.map((o) => o.kind)).toEqual(["ok", "ok", "ok"]);
    expect(world.cloudFetchEnds).toHaveLength(3);
    for (const end of world.cloudFetchEnds)
      expect(end).toBeLessThanOrEqual(RELAY_ANSWER_BUDGET_MS);
  });

  it("does not start a cloud call whose gate turn comes too late for the answer budget", async () => {
    const world = await fake({
      localUp: false,
      cloudCostMs: 140000,
      localCostMs: 0,
    });
    // First call takes its cloud turn at once and spends 140 s; the second call's turn comes at elapsed 140 s.
    const outcomes: EngineOutcome[] = await Promise.all([
      runEngine(request(), world.deps, leasedCall(request())),
      runEngine(request(), world.deps, leasedCall(request())),
    ]);
    expect(outcomes[0]?.kind).toBe("ok");
    expect(outcomes[1]).toEqual({ kind: "failure", reason: "timeout" });
    expect(world.cloudFetchEnds).toHaveLength(1);
  });

  it("does not start a cloud call on a 90 s tier whose gate turn comes too late for the answer budget", async () => {
    const world = await fake({
      localUp: false,
      cloudCostMs: 140000,
      localCostMs: 0,
    });
    const route: RelayRoute = {
      entries: [{ tier: "mid", engine: "cloud", deadline_ms: 90000 }],
      cloud_retry_backoff_ms: 0,
      level: "quick",
    };
    const cloudRequest = { ...request(), target: "cloud" as const };
    // First call takes its cloud turn at once and spends 140 s; the second call's turn comes at elapsed 140 s.
    const outcomes: EngineOutcome[] = await Promise.all([
      runEngine(cloudRequest, world.deps, leasedCall(cloudRequest, route)),
      runEngine(cloudRequest, world.deps, leasedCall(cloudRequest, route)),
    ]);
    expect(outcomes[0]?.kind).toBe("ok");
    expect(outcomes[1]).toEqual({ kind: "failure", reason: "timeout" });
    expect(world.cloudFetchEnds).toHaveLength(1);
  });

  it("reports the engine timeout for a gate turn that comes after the whole answer budget is spent", async () => {
    const world = await fake({
      localUp: false,
      cloudCostMs: RELAY_ANSWER_BUDGET_MS + 5000,
      localCostMs: 0,
    });
    const cloudRequest = { ...request(), target: "cloud" as const };
    const outcomes: EngineOutcome[] = await Promise.all([
      runEngine(cloudRequest, world.deps, leasedCall(cloudRequest)),
      runEngine(cloudRequest, world.deps, leasedCall(cloudRequest)),
    ]);
    expect(outcomes[1]).toEqual({ kind: "failure", reason: "timeout" });
    expect(world.cloudFetchEnds).toHaveLength(1);
  });

  it("sends the next setup the budget left when no lane wait used up the turn", async () => {
    const world = await fake({ localUp: false, cloudCostMs: 0, localCostMs: 0 });
    await saveSetup(world.deps.storage, {
      id: "setup-second",
      name: "Second",
      kind: "openai",
      baseUrl: "https://cloud-second.test/v1",
      apiKey: "sk-second-key",
    });
    await saveLevel(world.deps.storage, "quick", [
      { setupId: SETUP_ID, model: "cloud-model" },
      { setupId: "setup-second", model: "cloud-model" },
    ]);
    const secondUrls: string[] = [];
    // The first setup answers 402 after 140 s on the clock, so 55 s are left for the second.
    const fetch402: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://cloud.test/v1")) {
        world.advanceMs(140000);
        return json({ error: "no credit" }, 402);
      }
      if (url.startsWith("https://cloud-second.test/v1")) {
        secondUrls.push(url);
        return chatOk();
      }
      return world.deps.fetch(input, init);
    };
    const outcome = await runEngine(request(), { ...world.deps, fetch: fetch402 }, leasedCall(request()));
    expect(outcome.kind).toBe("ok");
    expect(secondUrls).toHaveLength(1);
  });

  it("keeps the attempt and answered-by record of a setup that was sent the call before the budget ran out", async () => {
    const world = await fake({ localUp: false, cloudCostMs: 0, localCostMs: 0 });
    const SECOND_BASE = "https://cloud-second.test/v1";
    await saveSetup(world.deps.storage, {
      id: "setup-second",
      name: "Second",
      kind: "openai",
      baseUrl: SECOND_BASE,
      apiKey: "sk-second-key",
    });
    await saveLevel(world.deps.storage, "quick", [
      { setupId: SETUP_ID, model: "cloud-model" },
      { setupId: "setup-second", model: "cloud-model" },
    ]);
    // The first setup answers 402 after 200 s, past the whole budget; the second setup is never sent the call.
    let firstAnswered = false;
    const cloudUrls: string[] = [];
    const fetch402: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://cloud.test/v1") && !firstAnswered) {
        firstAnswered = true;
        cloudUrls.push(url);
        world.advanceMs(200000);
        return new Response(JSON.stringify({ error: "no credit" }), {
          status: 402,
          headers: { "Content-Type": "application/json" },
        });
      }
      return world.deps.fetch(input, init);
    };
    const deps: EngineDeps = { ...world.deps, fetch: fetch402 };
    const outcome = await runEngine(request(), deps, leasedCall(request()));
    expect(outcome).toEqual({
      kind: "failure",
      reason: "timeout",
      attempts: [
        { tier: "kata-l", reason: "local_unreachable" },
        { tier: "low", reason: "no_credit" },
      ],
    });
    expect(cloudUrls).toHaveLength(1);
    expect(await world.deps.storage.get(answeredByStorageKey("quick"))).toEqual({
      [answeredByStorageKey("quick")]: {
        kind: "failed",
        tries: [{ setupName: "Main", model: "cloud-model", reason: "no_credit" }],
        at: 200000,
      },
    });
  });

  it("still runs the cloud call after a local answer that took LOCAL_MODEL_TIMEOUT_MS", async () => {
    const world = await fake({
      localUp: true,
      cloudCostMs: 60000,
      localCostMs: LOCAL_MODEL_TIMEOUT_MS,
    });
    const outcome = await runEngine(request(), world.deps, leasedCall(request()));
    expect(outcome.kind).toBe("ok");
    expect(world.cloudFetchEnds).toHaveLength(1);
    expect(world.cloudFetchEnds[0]).toBeLessThanOrEqual(RELAY_ANSWER_BUDGET_MS);
  });

  it("does not send a queued cloud call whose turn comes after the budget ran out while it waited", async () => {
    const world = await fake({ localUp: false, cloudCostMs: 0, localCostMs: 0 });
    // A serialising gate, same shape as the one startRelayLoop builds.
    let cloudTail: Promise<unknown> = Promise.resolve();
    let gateCalls = 0;
    let markSecondQueued!: () => void;
    const secondQueued = new Promise<void>((resolve) => {
      markSecondQueued = resolve;
    });
    const cloudGate = <T>(run: () => Promise<T>): Promise<T> => {
      gateCalls += 1;
      if (gateCalls === 2) markSecondQueued();
      const next = cloudTail.then(run, run);
      cloudTail = next.catch(() => undefined);
      return next;
    };
    // The first cloud fetch holds its turn until the test releases it.
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let markFirstSent!: () => void;
    const firstSent = new Promise<void>((resolve) => {
      markFirstSent = resolve;
    });
    let firstCloudFetch = true;
    const holdingFetch: typeof fetch = async (input, init) => {
      if (String(input).startsWith(CLOUD_BASE) && firstCloudFetch) {
        firstCloudFetch = false;
        markFirstSent();
        await firstHeld;
      }
      return world.deps.fetch(input, init);
    };
    const deps: EngineDeps = { ...world.deps, fetch: holdingFetch, cloudGate };
    const first = runEngine(request(), deps, leasedCall(request()));
    const second = runEngine(request(), deps, leasedCall(request()));
    // The clock moves only after the first call read its budget and sent: it holds the turn then.
    await Promise.all([firstSent, secondQueued]);
    world.advanceMs(150000);
    releaseFirst();
    const outcomes = await Promise.all([first, second]);
    expect(outcomes[0]?.kind).toBe("ok");
    expect(outcomes[1]).toEqual({ kind: "failure", reason: "timeout" });
    expect(world.cloudFetchEnds).toHaveLength(1);
  });
});
