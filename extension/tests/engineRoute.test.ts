import { afterEach, describe, expect, it, vi } from "vitest";
import type { RelayCall, RelayRouteEntry } from "../src/coreClientRelay";
import { RELAY_ANSWER_BUDGET_MS } from "../src/config";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";
import type { NeutralRequest } from "../src/neutral";
import { runRoute, type RouteDeps } from "../src/engineRoute";
import { storedSetups, twoSetups } from "./routeSetups";

const CLOUD_BASE = "https://cloud.test/v1";
const LOCAL_HOST = "http://127.0.0.1:";
const LOCAL_DEADLINE_MS = 20;
const STORED_KEY_MODEL = "stored-model";
const LOCAL_ENTRY: RelayRouteEntry = {
  tier: "kata-m",
  engine: "local",
  deadline_ms: LOCAL_DEADLINE_MS,
};
const CLOUD_ENTRY: RelayRouteEntry = {
  tier: "kata-c",
  engine: "cloud",
  deadline_ms: 5000,
};

/** How the fake local server answers its chat call. */
type LocalMode = "refuse" | "never" | "busy" | "empty" | "answer";
/** How the fake cloud host answers: a reply, or HTTP 500 every time. */
type CloudMode = "ok" | "fail";

interface Harness {
  deps: RouteDeps;
  urls: string[];
  /** Request body of each cloud fetch, as sent. */
  cloudBodies: string[];
  /** Fake clock reading (ms) at each cloud fetch, in send order. */
  cloudStartsMs: number[];
}

afterEach(() => {
  vi.restoreAllMocks();
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function chatOk(): Response {
  return json({
    choices: [{ message: { content: "answer" } }],
    usage: { prompt_tokens: 3, completion_tokens: 4 },
  });
}

function request(temperature: number | null = null): NeutralRequest {
  return {
    v: 2,
    target: "local",
    task_class: "test",
    system: "system",
    user: "hello",
    images: [],
    temperature,
    max_tokens: 10,
  };
}

function call(
  entries: readonly RelayRouteEntry[],
  target: "local" | "cloud",
): RelayCall {
  return {
    id: 1,
    leaseExpiresAt: "2030-01-01T00:00:00Z",
    request: request(),
    target,
    route: { entries: [...entries], cloud_retry_backoff_ms: 0, level: "quick" },
  };
}

/** Fake local chat answer. "never" waits for the abort and moves the fake clock to the entry deadline first. */
function localChat(
  mode: LocalMode,
  init: RequestInit | undefined,
  state: { nowMs: number },
): Promise<Response> {
  switch (mode) {
    case "refuse":
      return Promise.reject(new TypeError("fetch failed"));
    case "never":
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          state.nowMs = LOCAL_DEADLINE_MS;
          reject(new DOMException("The operation timed out.", "TimeoutError"));
        });
      });
    case "busy":
      return Promise.resolve(new Response("busy", { status: 503 }));
    case "empty":
      return Promise.resolve(json({ choices: [{ message: { content: "" } }] }));
    case "answer":
      return Promise.resolve(chatOk());
  }
}

function harness(local: LocalMode, cloud: CloudMode, startedAt = 0, gateWaitMs = 0): Harness {
  const state = { nowMs: 0 };
  const urls: string[] = [];
  const cloudBodies: string[] = [];
  const cloudStartsMs: number[] = [];
  const fetchFn = (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith("/v1/models"))
      return Promise.resolve(json({ data: [{ id: "kata-l" }] }));
    if (url.startsWith(CLOUD_BASE)) {
      cloudBodies.push(String(init?.body ?? ""));
      cloudStartsMs.push(state.nowMs);
      return Promise.resolve(
        cloud === "fail" ? new Response("error", { status: 500 }) : chatOk(),
      );
    }
    return localChat(local, init, state);
  };
  const deps: RouteDeps = {
    fetch: fetchFn,
    permissions: { contains: () => Promise.resolve(true) },
    clock: { now: () => state.nowMs },
    cache: { model: {} },
    settings: DEFAULT_LOCAL_MODEL_SETTINGS,
    setups: storedSetups(STORED_KEY_MODEL, CLOUD_BASE),
    startedAt,
    // A gate whose turn comes after gateWaitMs on the clock, as a wait for the cloud lane does.
    ...(gateWaitMs > 0
      ? {
          cloudGate: <T>(run: () => Promise<T>): Promise<T> => {
            state.nowMs += gateWaitMs;
            return run();
          },
        }
      : {}),
  };
  return { deps, urls, cloudBodies, cloudStartsMs };
}

/** Model named in each cloud request body, in send order. */
function cloudModels(h: Harness): unknown[] {
  return h.cloudBodies.map((body) => JSON.parse(body).model);
}

/** Abort timeouts (ms) the route gave its signals, in call order. */
function abortTimeouts(spy: { mock: { calls: unknown[][] } }): unknown[] {
  return spy.mock.calls.map((args) => args[0]);
}

describe("runRoute: local entry fails, cloud entry answers", () => {
  it.each([
    ["refuse", "local_unreachable"],
    ["never", "local_timeout"],
    ["busy", "local_busy"],
    ["empty", "model_error"],
  ] as const)(
    "local %s hands over to the cloud entry with reason %s",
    async (local, reason) => {
      const h = harness(local, "ok");
      const run = await runRoute(
        call([LOCAL_ENTRY, CLOUD_ENTRY], "local"),
        request(),
        h.deps,
      );
      expect(run.outcome).toMatchObject({
        kind: "ok",
        result: { engine: "cloud", text: "answer" },
      });
      expect(run.attempts).toEqual([{ reason, tier: "kata-m" }]);
      expect(cloudModels(h)).toEqual([STORED_KEY_MODEL]);
      expect(h.cloudStartsMs).toHaveLength(1);
      expect(h.cloudStartsMs[0]).toBeLessThanOrEqual(LOCAL_DEADLINE_MS);
    },
  );

  it("gives the local entry its deadline_ms as the abort timeout", async () => {
    const h = harness("never", "ok");
    const spy = vi.spyOn(AbortSignal, "timeout");
    await runRoute(
      call([LOCAL_ENTRY, CLOUD_ENTRY], "local"),
      request(),
      h.deps,
    );
    expect(abortTimeouts(spy)).toContain(LOCAL_DEADLINE_MS);
  });
});

describe("runRoute: local entry timeout is the smaller of deadline_ms and budget left", () => {
  it("times the local entry out at the budget left, not at deadline_ms", async () => {
    const budgetLeftMs = 7;
    expect(budgetLeftMs).toBeLessThan(LOCAL_DEADLINE_MS);
    const startedAt = budgetLeftMs - RELAY_ANSWER_BUDGET_MS;
    const h = harness("never", "ok", startedAt);
    const spy = vi.spyOn(AbortSignal, "timeout");
    const run = await runRoute(call([LOCAL_ENTRY], "local"), request(), h.deps);
    expect(run.outcome).toEqual({ kind: "failure", reason: "local_timeout" });
    expect(abortTimeouts(spy)).toContain(budgetLeftMs);
    expect(abortTimeouts(spy)).not.toContain(LOCAL_DEADLINE_MS);
  });
});

describe("runRoute: cloud entry timeout and temperature", () => {
  it("gives the cloud entry the smaller of deadline_ms and budget left", async () => {
    const budgetLeftMs = 9;
    expect(budgetLeftMs).toBeLessThan(CLOUD_ENTRY.deadline_ms);
    const h = harness("refuse", "ok", budgetLeftMs - RELAY_ANSWER_BUDGET_MS);
    const spy = vi.spyOn(AbortSignal, "timeout");
    await runRoute(call([CLOUD_ENTRY], "cloud"), request(), h.deps);
    expect(abortTimeouts(spy)).toContain(budgetLeftMs);
    expect(abortTimeouts(spy)).not.toContain(CLOUD_ENTRY.deadline_ms);
  });

  it("sends no temperature to the cloud model even when the request sets one", async () => {
    const h = harness("refuse", "ok");
    await runRoute(call([CLOUD_ENTRY], "cloud"), request(0.7), h.deps);
    expect(h.cloudBodies).toHaveLength(1);
    expect(JSON.parse(h.cloudBodies[0] ?? "{}")).not.toHaveProperty(
      "temperature",
    );
  });
});

describe("runRoute: a cloud turn out of budget does not end the chain", () => {
  const GATE_ENTRY: RelayRouteEntry = {
    tier: "kata-c",
    engine: "cloud",
    deadline_ms: 60000,
  };

  it("runs a later local entry when the cloud gate turn leaves too little budget for a cloud call", async () => {
    const h = harness("answer", "ok", 0, 150000);
    h.deps.order = "cloud";
    const run = await runRoute(
      call([GATE_ENTRY, LOCAL_ENTRY], "local"),
      request(),
      h.deps,
    );
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { engine: "local", text: "answer" },
    });
    expect(h.cloudBodies).toHaveLength(0);
    expect(run.attempts).toEqual([]);
  });

  it("reports the engine timeout when no entry after the cloud timeout answers", async () => {
    const h = harness("refuse", "ok", 0, 150000);
    h.deps.order = "cloud";
    const run = await runRoute(
      call([GATE_ENTRY, LOCAL_ENTRY], "local"),
      request(),
      h.deps,
    );
    expect(run.outcome).toEqual({ kind: "failure", reason: "timeout" });
    expect(run.attempts).toEqual([]);
    expect(h.cloudBodies).toHaveLength(0);
  });
});

describe("runRoute: cloud-only route", () => {
  it("makes no fetch to the local host", async () => {
    const h = harness("refuse", "ok");
    const run = await runRoute(call([CLOUD_ENTRY], "cloud"), request(), h.deps);
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { engine: "cloud" },
    });
    expect(h.urls.filter((url) => url.startsWith(LOCAL_HOST))).toEqual([]);
  });
});

describe("runRoute: cloud failures", () => {
  it("local down and cloud 500 twice gives all_failed", async () => {
    const h = harness("refuse", "fail");
    const run = await runRoute(
      call([LOCAL_ENTRY, CLOUD_ENTRY], "local"),
      request(),
      h.deps,
    );
    expect(run.outcome).toEqual({ kind: "failure", reason: "all_failed" });
    expect(run.attempts.map((a) => a.reason)).toEqual([
      "local_unreachable",
      "cloud_error",
    ]);
    expect(h.cloudBodies.length).toBe(2);
  });

  it("one cloud entry with cloud 500 twice gives cloud_error", async () => {
    const h = harness("refuse", "fail");
    const run = await runRoute(call([CLOUD_ENTRY], "cloud"), request(), h.deps);
    expect(run.outcome).toEqual({ kind: "failure", reason: "cloud_error" });
    expect(run.attempts).toEqual([{ reason: "cloud_error", tier: "kata-c" }]);
    expect(h.cloudBodies.length).toBe(2);
  });
});

describe("runRoute: attempts stay within the four the core accepts", () => {
  it("holds two local entries and two setups when the chain names two tiers of each engine", async () => {
    const h = harness("refuse", "fail");
    h.deps.setups = twoSetups(STORED_KEY_MODEL, CLOUD_BASE, `${CLOUD_BASE}/second`);
    const run = await runRoute(
      call([LOCAL_ENTRY, LOCAL_ENTRY, CLOUD_ENTRY, CLOUD_ENTRY], "local"),
      request(),
      h.deps,
    );
    expect(run.attempts.map((attempt) => attempt.tier)).toEqual(["kata-m", "kata-m", "kata-c", "kata-c"]);
  });
});

describe("runRoute: cloud entry calls the model of the person's level entry", () => {
  it("a route entry that names another model still sends the stored model", async () => {
    const h = harness("refuse", "ok");
    const entry: RelayRouteEntry = {
      tier: "kata-c",
      engine: "cloud",
      model: "cloud-model",
      deadline_ms: 5000,
    };
    await runRoute(call([entry], "cloud"), request(), h.deps);
    expect(cloudModels(h)).toEqual([STORED_KEY_MODEL]);
  });

  it("an entry with no model field sends the stored model", async () => {
    const h = harness("refuse", "ok");
    const entry: RelayRouteEntry = {
      tier: "kata-c",
      engine: "cloud",
      deadline_ms: 5000,
    };
    await runRoute(call([entry], "cloud"), request(), h.deps);
    expect(cloudModels(h)).toEqual([STORED_KEY_MODEL]);
  });

  it("the posted result names the stored model in usage.model", async () => {
    const h = harness("refuse", "ok");
    const entry: RelayRouteEntry = {
      tier: "kata-c",
      engine: "cloud",
      model: "cloud-model",
      deadline_ms: 5000,
    };
    const run = await runRoute(call([entry], "cloud"), request(), h.deps);
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { usage: { model: STORED_KEY_MODEL } },
    });
  });

  it("an entry with an empty model sends the stored key model", async () => {
    const h = harness("refuse", "ok");
    const entry: RelayRouteEntry = {
      tier: "kata-c",
      engine: "cloud",
      model: "",
      deadline_ms: 5000,
    };
    await runRoute(call([entry], "cloud"), request(), h.deps);
    expect(cloudModels(h)).toEqual([STORED_KEY_MODEL]);
  });
});
