import { describe, expect, it } from "vitest";
import { runEngine, type EngineCache, type EngineDeps } from "../src/engine";
import { loadEngineOrder, saveEngineOrder, type EngineOrder } from "../src/engineOrder";
import { answeredByStorageKey } from "../src/answeredBy";
import { leasedCall, seedSetups } from "./routeSetups";
import { loadModelFallback } from "../src/engineStatus";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings, type LocalModelSettings } from "../src/localModel";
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

/** Local model list (default: the kata-l level), and a chat answer per engine: local is the 127.0.0.1 server, cloud is CLOUD_BASE. */
function serve(statuses: { local?: number; cloud?: number; models?: string[] }): (url: string) => Response {
  const ids = statuses.models ?? ["kata-l"];
  return (url) => {
    if (url.endsWith("/v1/models")) return json({ data: ids.map((id) => ({ id })) });
    return url.startsWith(CLOUD_BASE) ? chat(statuses.cloud ?? 200) : chat(statuses.local ?? 200);
  };
}

interface Options {
  cloudKey?: boolean;
  granted?: boolean;
  order?: EngineOrder;
  localSettings?: LocalModelSettings;
  answer: (url: string) => Response;
}

/** A non-loopback local model host: needs a host permission grant. Fake host, not a real address. */
const REMOTE_LOCAL_SETTINGS: LocalModelSettings = { ...DEFAULT_LOCAL_MODEL_SETTINGS, scheme: "https", host: "llm.test" };

/** Builds the deps and the recorded fetch URLs. The fake permission grants the cloud host when granted. */
async function harness(
  options: Options,
): Promise<{ deps: EngineDeps; urls: string[]; bodies: string[]; storage: TestArea }> {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, options.localSettings ?? DEFAULT_LOCAL_MODEL_SETTINGS);
  if (options.cloudKey ?? true) {
    await seedSetups(storage, "cloud-model", CLOUD_BASE);
  }
  if (options.order !== undefined) await saveEngineOrder(storage, options.order);
  const urls: string[] = [];
  const bodies: string[] = [];
  const fetchFn = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    urls.push(url);
    if (typeof init?.body === "string") bodies.push(init.body);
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
  return { deps, urls, bodies, storage };
}

function request(target: EngineName, user = "hello", taskClass = "test"): NeutralRequest {
  return { v: 2, target, task_class: taskClass, system: "system", user, images: [], temperature: null, max_tokens: 10 };
}

/** The same request with one image attached. Fake payload, not a real picture. */
function withImage(base: NeutralRequest): NeutralRequest {
  return { ...base, images: [{ media_type: "image/png", base64: "AAAA" }] };
}

/** The model names sent to the chat endpoints, in call order. */
function sentModels(bodies: readonly string[]): unknown[] {
  return bodies.map((body) => (JSON.parse(body) as { model?: unknown }).model);
}

const isCloudUrl = (url: string): boolean => url.startsWith(CLOUD_BASE);
const isLocalChatUrl = (url: string): boolean => url.startsWith(LOCAL_CHAT_PREFIX) && url.includes("/chat/");

describe("runEngine", () => {
  it("local_first_ok_runs_local_and_stores_last_engine", async () => {
    const { deps, urls, storage } = await harness({ answer: serve({}) });
    const before = storage.writes.length;
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome).toEqual({
      kind: "ok",
      result: { v: 2, engine: "local", text: "answer", usage: { input_tokens: 3, output_tokens: 4, model: "kata-l" } },
      attempts: [],
    });
    expect(urls.some(isCloudUrl)).toBe(false);
    expect(storage.writes.slice(before)).toEqual(["lastEngine"]);
  });

  it("local_refused_falls_through_to_cloud_ok", async () => {
    const { deps, urls } = await harness({ answer: serve({ local: 503 }) });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome.kind).toBe("ok");
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("cloud");
    expect(urls.some(isLocalChatUrl)).toBe(true);
    expect(urls.some(isCloudUrl)).toBe(true);
  });

  it("cloud_first_override_calls_cloud_before_local", async () => {
    const { deps, urls } = await harness({ order: "cloud", answer: serve({}) });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("cloud");
    expect(urls.some(isLocalChatUrl)).toBe(false);
  });

  it("neither_engine_usable_gives_no_engine", async () => {
    const { deps } = await harness({ cloudKey: false, answer: serve({ models: [] }) });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome).toEqual({ kind: "failure", reason: "no_engine", missing: "both", attempts: [{ reason: "local_unreachable", tier: "kata-l" }, { reason: "no_key", tier: "low" }] });
  });

  it("ungranted_cloud_host_gives_permission_missing_and_no_cloud_request", async () => {
    const { deps, urls } = await harness({ granted: false, answer: serve({ models: [] }) });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome).toEqual({ kind: "failure", reason: "permission_missing", missing: "permission", attempts: [{ reason: "local_unreachable", tier: "kata-l" }, { reason: "permission_missing", tier: "low" }] });
    expect(urls.some(isCloudUrl)).toBe(false);
  });

  it("ungranted_cloud_host_falls_through_to_local", async () => {
    const { deps, urls } = await harness({ granted: false, order: "cloud", answer: serve({}) });
    const outcome = await runEngine(request("cloud"), deps, leasedCall(request("cloud")));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
    expect(urls.some(isCloudUrl)).toBe(false);
  });

  it("secret_in_cloud_text_blocks_before_any_cloud_fetch", async () => {
    const { deps, urls } = await harness({ answer: serve({ models: [] }) });
    const outcome = await runEngine(request("cloud", `key ${AWS_KEY}`), deps, leasedCall(request("cloud", `key ${AWS_KEY}`)));
    expect(outcome).toEqual({
      kind: "failure",
      reason: "secret_blocked",
      guard: { rule: "aws_access_key", foundIn: "user" },
      attempts: [],
    });
    expect(urls).toEqual([]);
  });

  it("secret_in_cloud_system_text_reports_found_in_system", async () => {
    const { deps, urls } = await harness({ answer: serve({ models: [] }) });
    const outcome = await runEngine({ ...request("cloud"), system: `key ${AWS_KEY}` }, deps, leasedCall(request("cloud")));
    expect(outcome).toEqual({
      kind: "failure",
      reason: "secret_blocked",
      guard: { rule: "aws_access_key", foundIn: "system" },
      attempts: [],
    });
    expect(urls).toEqual([]);
  });

  it("local_text_with_secret_is_not_scanned", async () => {
    const { deps } = await harness({ answer: serve({}) });
    const outcome = await runEngine(request("local", `key ${AWS_KEY}`), deps, leasedCall(request("local", `key ${AWS_KEY}`)));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
  });

  it("failure_writes_only_the_answered_by_record", async () => {
    const { deps, storage } = await harness({ answer: serve({ cloud: 503, models: [] }) });
    const before = storage.writes.length;
    const outcome = await runEngine(request("cloud"), deps, leasedCall(request("cloud")));
    expect(outcome.kind).toBe("failure");
    // The tried cloud setup is recorded as the level's answer; nothing else is written.
    expect(storage.writes.slice(before)).toEqual([answeredByStorageKey("quick")]);
  });

  it("chosen_level_listed_is_the_model_sent_with_no_fallback", async () => {
    const { deps, bodies, storage } = await harness({ answer: serve({ models: ["other", "kata-l"] }) });
    await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(sentModels(bodies)).toEqual(["kata-l"]);
    expect(await loadModelFallback(storage)).toBeNull();
  });

  it("chosen_level_missing_uses_first_listed_and_saves_fallback", async () => {
    const { deps, bodies, storage } = await harness({ answer: serve({ models: ["llama3", "phi"] }) });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
    expect(sentModels(bodies)).toEqual(["llama3"]);
    expect(await loadModelFallback(storage)).toEqual({ chosen: "kata-l", used: "llama3" });
  });

  it("calls_after_fallback_send_the_same_model", async () => {
    const { deps, bodies } = await harness({ answer: serve({ models: ["llama3", "phi"] }) });
    await runEngine(request("local"), deps, leasedCall(request("local")));
    await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(sentModels(bodies)).toEqual(["llama3", "llama3"]);
  });

  it("vision_skips_local_and_goes_to_cloud", async () => {
    const { deps, urls } = await harness({ answer: serve({}) });
    const outcome = await runEngine(request("local", "hello", "vision"), deps, leasedCall(request("local", "hello", "vision")));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("cloud");
    expect(urls.some(isLocalChatUrl)).toBe(false);
  });

  it("image_request_with_key_calls_cloud_once_and_never_fetches_local", async () => {
    const { deps, urls } = await harness({ answer: serve({}) });
    const outcome = await runEngine(withImage(request("local")), deps, leasedCall(withImage(request("local"))));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("cloud");
    expect(urls.filter(isCloudUrl)).toHaveLength(1);
    expect(urls.filter((url) => !isCloudUrl(url))).toEqual([]);
  });

  it("image_request_without_key_fails_with_images_and_never_fetches_local", async () => {
    const { deps, urls } = await harness({ cloudKey: false, answer: serve({}) });
    const outcome = await runEngine(withImage(request("local")), deps, leasedCall(withImage(request("local"))));
    expect(outcome).toEqual({ kind: "failure", reason: "no_engine", missing: "images", attempts: [{ reason: "no_key", tier: "low" }] });
    expect(urls).toEqual([]);
  });

  it("ungranted_remote_local_host_gives_local_permission_and_is_never_fetched", async () => {
    const { deps, urls } = await harness({
      granted: false,
      localSettings: REMOTE_LOCAL_SETTINGS,
      answer: serve({}),
    });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome).toEqual({ kind: "failure", reason: "no_engine", missing: "local_permission", attempts: [{ reason: "permission_missing", tier: "low" }] });
    expect(urls).toEqual([]);
  });

  it("granted_remote_local_host_runs_local", async () => {
    const { deps, urls } = await harness({
      localSettings: REMOTE_LOCAL_SETTINGS,
      answer: serve({}),
    });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
    expect(urls.some((url) => new URL(url).hostname === REMOTE_LOCAL_SETTINGS.host)).toBe(true);
  });

  it("loopback_http_local_needs_no_grant", async () => {
    const { deps } = await harness({ granted: false, answer: serve({}) });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
  });

  it("failed_probe_is_retried_on_the_next_call", async () => {
    const ok = serve({});
    let listings = 0;
    const { deps } = await harness({
      answer: (url) => {
        if (url.endsWith("/v1/models")) {
          listings += 1;
          if (listings === 1) return new Response("down", { status: 503 });
        }
        return ok(url);
      },
    });
    const first = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(first.kind === "ok" && first.result.engine).toBe("cloud");
    const second = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(second.kind === "ok" && second.result.engine).toBe("local");
  });

  it("failed_probe_with_no_cloud_key_gives_no_engine_with_missing_note", async () => {
    const ok = serve({});
    const { deps } = await harness({
      cloudKey: false,
      answer: (url) => (url.endsWith("/v1/models") ? new Response("down", { status: 503 }) : ok(url)),
    });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome).toEqual({ kind: "failure", reason: "no_engine", missing: "both", attempts: [{ reason: "local_unreachable", tier: "kata-l" }, { reason: "no_key", tier: "low" }] });
  });

  it("fresh_deps_with_reachable_local_model_probe_and_answer_local", async () => {
    const { deps, urls } = await harness({ answer: serve({}) });
    const outcome = await runEngine(request("local"), deps, leasedCall(request("local")));
    expect(outcome.kind === "ok" && outcome.result.engine).toBe("local");
    expect(urls.some((url) => url.endsWith("/v1/models"))).toBe(true);
  });
});

describe("loadEngineOrder", () => {
  it("engine_order_defaults_to_auto_when_unset", async () => {
    expect(await loadEngineOrder(memoryArea())).toBe("auto");
  });
});
