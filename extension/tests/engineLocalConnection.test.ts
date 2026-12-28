import { afterEach, describe, expect, it, vi } from "vitest";
import { runEngine, type EngineDeps } from "../src/engine";
import { leasedCall, seedSetups } from "./routeSetups";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings } from "../src/localModel";
import { saveEngineOrder, type EngineOrder } from "../src/engineOrder";
import { LOCAL_MODEL_TIMEOUT_MS, RELAY_ANSWER_BUDGET_MS, REQUEST_TIMEOUT_MS } from "../src/config";
import type { NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";

const CLOUD_BASE = "https://cloud.test/v1";
const LOCAL_CHAT_PREFIX = "http://127.0.0.1:";

/** One local chat answer: a reply, an HTTP status, or a dropped connection. afterMs advances the clock before the drop; thenDown takes the local server down after it. */
type LocalChat =
  | { kind: "ok" }
  | { kind: "status"; status: number }
  | { kind: "drop"; thenDown?: boolean; afterMs?: number };

interface Script {
  /** Whether the local server lists its model when probed, at the start of the run. */
  localUp: boolean;
  /** Local chat answers in call order; the last one repeats. */
  local: readonly LocalChat[];
  cloudKey: boolean;
  /** Saved engine order; absent keeps the default order. */
  order?: EngineOrder;
  /** Each cloud fetch advances the clock by this many milliseconds before answering. */
  cloudCostMs?: number;
  /** A cloud fetch answers with an HTTP 500 instead of a reply. */
  cloudFails?: boolean;
}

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
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function chatOk(): Response {
  return json({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
}

function nth<T>(list: readonly T[], index: number): T {
  const item = list[Math.min(index, list.length - 1)];
  if (item === undefined) throw new Error("empty script");
  return item;
}

interface Harness {
  deps: EngineDeps;
  urls: string[];
}

/** Deps with a scripted local server and a cloud host that always answers. Fake host, not a real address. */
async function harness(script: Script): Promise<Harness> {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
  if (script.cloudKey) await seedSetups(storage, "cloud-model", CLOUD_BASE);
  if (script.order !== undefined) await saveEngineOrder(storage, script.order);
  const urls: string[] = [];
  let localUp = script.localUp;
  let localCall = 0;
  let clockMs = 0;
  const fetchFn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith("/v1/models")) {
      return localUp ? json({ data: [{ id: "kata-l" }] }) : new Response("down", { status: 503 });
    }
    if (url.startsWith(CLOUD_BASE)) {
      clockMs += script.cloudCostMs ?? 0;
      return script.cloudFails === true ? new Response("error", { status: 500 }) : chatOk();
    }
    if (init?.signal?.aborted === true) throw new DOMException("The operation timed out.", "TimeoutError");
    const answer = nth(script.local, localCall);
    localCall += 1;
    if (answer.kind === "ok") return chatOk();
    if (answer.kind === "status") return new Response("error", { status: answer.status });
    clockMs += answer.afterMs ?? 0;
    if (answer.thenDown === true) localUp = false;
    throw new TypeError("fetch failed");
  };
  const deps: EngineDeps = {
    fetch: fetchFn,
    storage,
    permissions: { contains: () => Promise.resolve(true) },
    clock: { now: () => clockMs },
    cache: { model: {} },
  };
  return { deps, urls };
}

function request(): NeutralRequest {
  return { v: 2, target: "local", task_class: "test", system: "system", user: "hello", images: [], temperature: null, max_tokens: 10 };
}

const isLocalChat = (url: string): boolean => url.startsWith(LOCAL_CHAT_PREFIX) && url.includes("/chat/");
const isCloud = (url: string): boolean => url.startsWith(CLOUD_BASE);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runEngine local connection", () => {
  it("connection_dropped_once_then_answers_retries_local_once", async () => {
    const { deps, urls } = await harness({ localUp: true, local: [{ kind: "drop" }, { kind: "ok" }], cloudKey: false });
    const outcome = await runEngine(request(), deps, leasedCall(request()));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
    expect(urls.filter(isLocalChat)).toHaveLength(2);
    expect(urls.some(isCloud)).toBe(false);
  });

  it("refused_and_probe_down_without_key_gives_no_engine", async () => {
    const { deps, urls } = await harness({
      localUp: true,
      local: [{ kind: "drop", thenDown: true }],
      cloudKey: false,
    });
    const outcome = await runEngine(request(), deps, leasedCall(request()));
    expect(outcome).toEqual({ kind: "failure", reason: "no_engine", missing: "both", attempts: [{ tier: "kata-l", reason: "local_unreachable" }, { tier: "low", reason: "no_key" }] });
    expect(urls.filter(isLocalChat)).toHaveLength(1);
  });

  it("refused_and_probe_down_with_key_falls_through_to_cloud", async () => {
    const { deps, urls } = await harness({
      localUp: true,
      local: [{ kind: "drop", thenDown: true }],
      cloudKey: true,
    });
    const outcome = await runEngine(request(), deps, leasedCall(request()));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("cloud");
    expect(urls.filter(isLocalChat)).toHaveLength(1);
    expect(urls.some(isCloud)).toBe(true);
  });

  it("http_500_from_local_is_model_error_with_one_call", async () => {
    const { deps, urls } = await harness({ localUp: true, local: [{ kind: "status", status: 500 }], cloudKey: false });
    const outcome = await runEngine(request(), deps, leasedCall(request()));
    expect(outcome).toEqual({ kind: "failure", reason: "model_error", attempts: [{ tier: "kata-l", reason: "model_error" }, { tier: "low", reason: "no_key" }] });
    expect(urls.filter(isLocalChat)).toHaveLength(1);
  });

  it("timeout_abort_is_not_retried", async () => {
    // The timeout signal is already aborted: the call fails as a timeout, not as a dropped connection.
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const { deps, urls } = await harness({ localUp: true, local: [{ kind: "drop" }], cloudKey: false });
    const outcome = await runEngine(request(), deps, leasedCall(request()));
    // A local deadline abort has its own route reason.
    expect(outcome).toEqual({ kind: "failure", reason: "local_timeout", attempts: [{ tier: "kata-l", reason: "local_timeout" }, { tier: "low", reason: "no_key" }] });
    expect(urls.filter(isLocalChat)).toHaveLength(1);
  });

  it("second local send times out after only the answer budget left by the dropped first call", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { deps, urls } = await harness({
      localUp: true,
      local: [{ kind: "drop", afterMs: 110000 }, { kind: "ok" }],
      cloudKey: false,
    });
    const outcome = await runEngine(request(), deps, leasedCall(request()));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
    expect(urls.filter(isLocalChat)).toHaveLength(2);
    // The probe timeouts (REQUEST_TIMEOUT_MS) are not chat sends; only the two chat timeouts count.
    const chatTimeouts = timeout.mock.calls.map(([ms]) => ms).filter((ms) => ms !== REQUEST_TIMEOUT_MS);
    expect(chatTimeouts).toEqual([LOCAL_MODEL_TIMEOUT_MS, RELAY_ANSWER_BUDGET_MS - 110000]);
  });

  it("no second local chat request when the dropped first call leaves no answer budget", async () => {
    const { deps, urls } = await harness({
      localUp: true,
      local: [{ kind: "drop", afterMs: RELAY_ANSWER_BUDGET_MS }, { kind: "ok" }],
      cloudKey: false,
    });
    const outcome = await runEngine(request(), deps, leasedCall(request()));
    expect(outcome).toEqual({ kind: "failure", reason: "timeout" });
    expect(urls.filter(isLocalChat)).toHaveLength(1);
  });

  it("local chat is not sent after a cloud call that ended at the answer budget", async () => {
    const { deps, urls } = await harness({
      localUp: true,
      local: [{ kind: "ok" }],
      cloudKey: true,
      order: "cloud",
      cloudCostMs: RELAY_ANSWER_BUDGET_MS,
      cloudFails: true,
    });
    const outcome = await runEngine(request(), deps, leasedCall(request()));
    expect(outcome.kind).toBe("failure");
    expect(urls.some(isCloud)).toBe(true);
    expect(urls.filter(isLocalChat)).toHaveLength(0);
  });
});
