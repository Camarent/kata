import { afterEach, describe, expect, it, vi } from "vitest";
import { runEngine, type EngineDeps } from "../src/engine";
import { saveCloudKey } from "../src/cloudKey";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings } from "../src/localModel";
import type { NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";

const CLOUD_BASE = "https://cloud.test/v1";
const LOCAL_CHAT_PREFIX = "http://127.0.0.1:";

/** One local chat answer: a reply, an HTTP status, or a dropped connection; thenDown takes the local server down after it. */
type LocalChat = { kind: "ok" } | { kind: "status"; status: number } | { kind: "drop"; thenDown?: boolean };

interface Script {
  /** Whether the local server lists its model when probed, at the start of the run. */
  localUp: boolean;
  /** Local chat answers in call order; the last one repeats. */
  local: readonly LocalChat[];
  cloudKey: boolean;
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
  if (script.cloudKey) await saveCloudKey(storage, "sk-test-key", CLOUD_BASE, { kind: "openai", model: "cloud-model" });
  const urls: string[] = [];
  let localUp = script.localUp;
  let localCall = 0;
  const fetchFn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith("/v1/models")) {
      return localUp ? json({ data: [{ id: "kata-l" }] }) : new Response("down", { status: 503 });
    }
    if (url.startsWith(CLOUD_BASE)) return chatOk();
    if (init?.signal?.aborted === true) throw new DOMException("The operation timed out.", "TimeoutError");
    const answer = nth(script.local, localCall);
    localCall += 1;
    if (answer.kind === "ok") return chatOk();
    if (answer.kind === "status") return new Response("error", { status: answer.status });
    if (answer.thenDown === true) localUp = false;
    throw new TypeError("fetch failed");
  };
  const deps: EngineDeps = {
    fetch: fetchFn,
    storage,
    permissions: { contains: () => Promise.resolve(true) },
    clock: { now: () => 1000 },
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
    const outcome = await runEngine("local", request(), deps);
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
    const outcome = await runEngine("local", request(), deps);
    expect(outcome).toEqual({ kind: "failure", reason: "no_engine", missing: "both" });
    expect(urls.filter(isLocalChat)).toHaveLength(1);
  });

  it("refused_and_probe_down_with_key_falls_through_to_cloud", async () => {
    const { deps, urls } = await harness({
      localUp: true,
      local: [{ kind: "drop", thenDown: true }],
      cloudKey: true,
    });
    const outcome = await runEngine("local", request(), deps);
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("cloud");
    expect(urls.filter(isLocalChat)).toHaveLength(1);
    expect(urls.some(isCloud)).toBe(true);
  });

  it("http_500_from_local_is_model_error_with_one_call", async () => {
    const { deps, urls } = await harness({ localUp: true, local: [{ kind: "status", status: 500 }], cloudKey: false });
    const outcome = await runEngine("local", request(), deps);
    expect(outcome).toEqual({ kind: "failure", reason: "model_error" });
    expect(urls.filter(isLocalChat)).toHaveLength(1);
  });

  it("timeout_abort_is_not_retried", async () => {
    // The timeout signal is already aborted: the call fails as a timeout, not as a dropped connection.
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const { deps, urls } = await harness({ localUp: true, local: [{ kind: "drop" }], cloudKey: false });
    const outcome = await runEngine("local", request(), deps);
    expect(outcome).toEqual({ kind: "failure", reason: "timeout" });
    expect(urls.filter(isLocalChat)).toHaveLength(1);
  });
});
