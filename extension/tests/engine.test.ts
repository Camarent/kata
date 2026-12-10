import { describe, expect, it } from "vitest";
import { runEngine, type EngineCache, type EngineDeps } from "../src/engine";
import { loadEngineOrder, saveEngineOrder, type EngineOrder } from "../src/engineOrder";
import { saveCloudKey } from "../src/cloudKey";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings } from "../src/localModel";
import type { EngineName, NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";

// Built from parts so the source holds no literal secret; scanSecrets finds the joined value.
const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";
const CLOUD_BASE = "https://cloud.test/v1";
const LOCAL_CHAT_PREFIX = "http://127.0.0.1:";

interface TestArea extends StorageArea {
  writes: string[];
}

/** In-memory storage that records the key of every write. */
function memoryArea(): TestArea {
  const data = new Map<string, unknown>();
  const writes: string[] = [];
  return {
    writes,
    async get(key) {
      const value = data.get(key);
      return value === undefined ? {} : { [key]: value };
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) {
        writes.push(key);
        data.set(key, value);
      }
    },
    async remove(key) {
      writes.push(key);
      data.delete(key);
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function chat(status: number): Response {
  if (status !== 200) return new Response("error", { status });
  return json({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
}

/** Local model list, and a chat answer per engine: local is the 127.0.0.1 server, cloud is CLOUD_BASE. */
function serve(statuses: { local?: number; cloud?: number }): (url: string) => Response {
  return (url) => {
    if (url.endsWith("/v1/models")) return json({ data: [{ id: "local-model" }] });
    return url.startsWith(CLOUD_BASE) ? chat(statuses.cloud ?? 200) : chat(statuses.local ?? 200);
  };
}

interface Options {
  localOn?: boolean;
  cloudKey?: boolean;
  granted?: boolean;
  order?: EngineOrder;
  answer: (url: string) => Response;
}

/** Builds the deps and the recorded fetch URLs. The fake permission grants the cloud host when granted. */
async function harness(options: Options): Promise<{ deps: EngineDeps; urls: string[]; storage: TestArea }> {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, {
    ...DEFAULT_LOCAL_MODEL_SETTINGS,
    modelName: options.localOn === false ? "" : "local-model",
  });
  if (options.cloudKey ?? true) {
    await saveCloudKey(storage, "sk-test-key", CLOUD_BASE, { kind: "openai", model: "cloud-model" });
  }
  if (options.order !== undefined) await saveEngineOrder(storage, options.order);
  const urls: string[] = [];
  const fetchFn = (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    return Promise.resolve(options.answer(url));
  };
  const cache: EngineCache = { model: {} };
  const deps: EngineDeps = {
    fetch: fetchFn,
    storage,
    permissions: { contains: () => Promise.resolve(options.granted ?? true) },
    clock: { now: () => 1000 },
    cache,
  };
  return { deps, urls, storage };
}

function request(target: EngineName, user = "hello"): NeutralRequest {
  return { v: 2, target, task_class: "test", system: "system", user, images: [], temperature: null, max_tokens: 10 };
}

const isCloudUrl = (url: string): boolean => url.startsWith(CLOUD_BASE);
const isLocalChatUrl = (url: string): boolean => url.startsWith(LOCAL_CHAT_PREFIX) && url.includes("/chat/");

describe("runEngine", () => {
  it("local_first_ok_runs_local_and_stores_last_engine", async () => {
    const { deps, urls, storage } = await harness({ answer: serve({}) });
    const before = storage.writes.length;
    const outcome = await runEngine("local", request("local"), deps);
    expect(outcome).toEqual({
      kind: "ok",
      result: { v: 2, engine: "local", text: "answer", usage: { input_tokens: 3, output_tokens: 4, model: "local-model" } },
    });
    expect(urls.some(isCloudUrl)).toBe(false);
    expect(storage.writes.slice(before)).toEqual(["lastEngine"]);
  });

  it("local_refused_falls_through_to_cloud_ok", async () => {
    const { deps, urls } = await harness({ answer: serve({ local: 503 }) });
    const outcome = await runEngine("local", request("local"), deps);
    expect(outcome.kind).toBe("ok");
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("cloud");
    expect(urls.some(isLocalChatUrl)).toBe(true);
    expect(urls.some(isCloudUrl)).toBe(true);
  });

  it("cloud_first_override_calls_cloud_before_local", async () => {
    const { deps, urls } = await harness({ order: "cloud", answer: serve({}) });
    const outcome = await runEngine("local", request("local"), deps);
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("cloud");
    expect(urls.some(isLocalChatUrl)).toBe(false);
  });

  it("neither_engine_usable_gives_no_engine", async () => {
    const { deps } = await harness({ localOn: false, cloudKey: false, answer: serve({}) });
    const outcome = await runEngine("local", request("local"), deps);
    expect(outcome).toEqual({ kind: "failure", reason: "no_engine", missing: "both" });
  });

  it("ungranted_cloud_host_falls_through_to_local", async () => {
    const { deps, urls } = await harness({ granted: false, order: "cloud", answer: serve({}) });
    const outcome = await runEngine("cloud", request("cloud"), deps);
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
    expect(urls.some(isCloudUrl)).toBe(false);
  });

  it("secret_in_cloud_text_blocks_before_any_cloud_fetch", async () => {
    const { deps, urls } = await harness({ localOn: false, answer: serve({}) });
    const outcome = await runEngine("cloud", request("cloud", `key ${AWS_KEY}`), deps);
    expect(outcome).toEqual({ kind: "failure", reason: "secret_blocked" });
    expect(urls).toEqual([]);
  });

  it("local_text_with_secret_is_not_scanned", async () => {
    const { deps } = await harness({ answer: serve({}) });
    const outcome = await runEngine("local", request("local", `key ${AWS_KEY}`), deps);
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
  });

  it("failure_writes_no_storage", async () => {
    const { deps, storage } = await harness({ localOn: false, answer: serve({ cloud: 503 }) });
    const before = storage.writes.length;
    const outcome = await runEngine("cloud", request("cloud"), deps);
    expect(outcome.kind).toBe("failure");
    expect(storage.writes.length).toBe(before);
  });
});

describe("loadEngineOrder", () => {
  it("engine_order_defaults_to_auto_when_unset", async () => {
    expect(await loadEngineOrder(memoryArea())).toBe("auto");
  });
});
