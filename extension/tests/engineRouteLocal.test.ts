import { describe, expect, it } from "vitest";
import { runEngine, type EngineCache, type EngineDeps } from "../src/engine";
import { saveCloudKey } from "../src/cloudKey";
import type { RelayCall, RelayRouteEntry } from "../src/coreClientRelay";
import { saveEngineOrder, type EngineOrder } from "../src/engineOrder";
import { loadModelFallback, saveModelFallback } from "../src/engineStatus";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  saveLocalModelSettings,
  type LocalModelSettings,
} from "../src/localModel";
import { defaultModelTable, CLOUD_ONLY_LEVEL } from "../src/modelLevels";
import { SETUP_ID, seedSetups } from "./routeSetups";
import { saveEntryTraits } from "../src/cloudSetups";
import type { EngineName, NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";

const CLOUD_BASE = "https://cloud.test/v1";
const LOCAL_ENTRY: RelayRouteEntry = {
  tier: "kata-l",
  engine: "local",
  model: "kata-l",
  deadline_ms: 5000,
};
const CLOUD_ENTRY: RelayRouteEntry = {
  tier: "kata-c",
  engine: "cloud",
  deadline_ms: 5000,
};
/** A non-loopback local host: its host permission is checked. Fake host, not a real address. */
const REMOTE_LOCAL_SETTINGS: LocalModelSettings = {
  ...DEFAULT_LOCAL_MODEL_SETTINGS,
  scheme: "https",
  host: "llm.test",
};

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
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function chat(status: number): Response {
  if (status !== 200) return new Response("error", { status });
  return json({
    choices: [{ message: { content: "answer" } }],
    usage: { prompt_tokens: 3, completion_tokens: 4 },
  });
}

interface Options {
  /** Model ids the local server lists. Default: kata-l. */
  models?: string[];
  /** The local server refuses every connection (probe and chat). */
  localDown?: boolean;
  /** HTTP status of each local chat answer. Default 200. */
  localStatus?: number;
  /** HTTP status of each cloud answer. Default 200. */
  cloudStatus?: number;
  /** A cloud key is stored. Default: stored. */
  key?: boolean;
  /** Which origins the fake permission grants. Default: all. */
  grants?: (origin: string) => boolean;
  settings?: LocalModelSettings;
  order?: EngineOrder;
}

interface Harness {
  deps: EngineDeps;
  storage: TestArea;
  /** Bodies of the requests that reached the local chat. */
  localChats: string[];
  /** Number of requests that reached the cloud host. */
  cloudRequests: () => number;
}

function answer(options: Options, url: string): Promise<Response> {
  if (url.startsWith(CLOUD_BASE))
    return Promise.resolve(chat(options.cloudStatus ?? 200));
  if (url.endsWith("/v1/models")) {
    if (options.localDown === true)
      return Promise.reject(new TypeError("fetch failed"));
    return Promise.resolve(
      json({ data: (options.models ?? ["kata-l"]).map((id) => ({ id })) }),
    );
  }
  if (options.localDown === true)
    return Promise.reject(new TypeError("fetch failed"));
  return Promise.resolve(chat(options.localStatus ?? 200));
}

async function harness(options: Options = {}): Promise<Harness> {
  const storage = memoryArea();
  await saveLocalModelSettings(
    storage,
    options.settings ?? DEFAULT_LOCAL_MODEL_SETTINGS,
  );
  if (options.key !== false) {
    await saveCloudKey(storage, "sk-test-key", CLOUD_BASE, {
      kind: "openai",
      model: "cloud-model",
    });
    await seedSetups(storage, "cloud-model", CLOUD_BASE);
  }
  if (options.order !== undefined)
    await saveEngineOrder(storage, options.order);
  const localChats: string[] = [];
  let cloudCount = 0;
  const fetchFn = (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const url = String(input);
    if (url.startsWith(CLOUD_BASE)) cloudCount += 1;
    else if (!url.endsWith("/v1/models"))
      localChats.push(typeof init?.body === "string" ? init.body : "");
    return answer(options, url);
  };
  const grants = options.grants ?? (() => true);
  const cache: EngineCache = { model: {} };
  const deps: EngineDeps = {
    fetch: fetchFn,
    storage,
    permissions: {
      contains: ({ origins }) => Promise.resolve(origins.every(grants)),
    },
    clock: { now: () => 1000 },
    cache,
  };
  return { deps, storage, localChats, cloudRequests: () => cloudCount };
}

function textRequest(): NeutralRequest {
  return {
    v: 2,
    target: "local",
    task_class: "tag",
    system: "system",
    user: "hello",
    images: [],
    temperature: null,
    max_tokens: 10,
  };
}

function imageRequest(): NeutralRequest {
  return {
    ...textRequest(),
    images: [{ media_type: "image/png", base64: "AA==" }],
  };
}

function call(
  entries: readonly RelayRouteEntry[],
  target: EngineName,
): RelayCall {
  return {
    id: 1,
    leaseExpiresAt: "2030-01-01T00:00:00Z",
    request: textRequest(),
    target,
    route: { entries: [...entries], cloud_retry_backoff_ms: 0, level: "quick" },
  };
}

describe("runEngine routed: the local model of the saved table (C1)", () => {
  it("sends the model the table names for the task class, not the entry's model", async () => {
    const h = await harness({
      models: ["kata-m", "kata-l"],
      settings: {
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        models: { ...defaultModelTable(), tag: "kata-m" },
      },
    });
    const outcome = await runEngine(
      "local",
      textRequest(),
      h.deps,
      call([LOCAL_ENTRY], "local"),
    );
    expect(outcome).toMatchObject({ kind: "ok", result: { engine: "local" } });
    expect(h.localChats).toHaveLength(1);
    expect(h.localChats[0]).toContain('"model":"kata-m"');
  });
});

describe("runEngine routed: a class set to the cloud only skips the local entry (C2)", () => {
  it("answers from the cloud and sends nothing to the local server", async () => {
    const h = await harness({
      settings: {
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        models: { ...defaultModelTable(), tag: CLOUD_ONLY_LEVEL },
      },
    });
    const outcome = await runEngine(
      "local",
      textRequest(),
      h.deps,
      call([LOCAL_ENTRY, CLOUD_ENTRY], "local"),
    );
    expect(outcome).toMatchObject({ kind: "ok", result: { engine: "cloud" } });
    expect(h.localChats).toHaveLength(0);
  });
});

describe("runEngine routed: the model fallback note (C3)", () => {
  it("stores the note when the server does not list the chosen model", async () => {
    const h = await harness({
      models: ["kata-l"],
      settings: {
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        models: { ...defaultModelTable(), tag: "kata-m" },
      },
    });
    const outcome = await runEngine(
      "local",
      textRequest(),
      h.deps,
      call([LOCAL_ENTRY], "local"),
    );
    expect(outcome).toMatchObject({ kind: "ok", result: { engine: "local" } });
    expect(await loadModelFallback(h.storage)).toEqual({
      chosen: "kata-m",
      used: "kata-l",
    });
  });

  it("clears a stored note when the chosen model answers", async () => {
    const h = await harness({
      models: ["kata-m"],
      settings: {
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        models: { ...defaultModelTable(), tag: "kata-m" },
      },
    });
    await saveModelFallback(h.storage, { chosen: "kata-x", used: "kata-y" });
    const outcome = await runEngine(
      "local",
      textRequest(),
      h.deps,
      call([LOCAL_ENTRY], "local"),
    );
    expect(outcome).toMatchObject({ kind: "ok", result: { engine: "local" } });
    expect(await loadModelFallback(h.storage)).toBeNull();
  });
});

describe("runEngine routed: the engine order (C4, C5, C6)", () => {
  it("cloud order runs the cloud entries before the local ones (C4)", async () => {
    const h = await harness({ order: "cloud" });
    const outcome = await runEngine(
      "local",
      textRequest(),
      h.deps,
      call([LOCAL_ENTRY, CLOUD_ENTRY], "local"),
    );
    expect(outcome).toMatchObject({ kind: "ok", result: { engine: "cloud" } });
    expect(h.localChats).toHaveLength(0);
  });

  it("local order starts at the first entry even when the call target is cloud (C5)", async () => {
    const h = await harness({ order: "local" });
    const outcome = await runEngine(
      "cloud",
      textRequest(),
      h.deps,
      call([LOCAL_ENTRY, CLOUD_ENTRY], "cloud"),
    );
    expect(outcome).toMatchObject({ kind: "ok", result: { engine: "local" } });
  });

  it("auto order starts at the first entry whose engine is the call target (C6)", async () => {
    const h = await harness({ order: "auto" });
    const outcome = await runEngine(
      "cloud",
      textRequest(),
      h.deps,
      call([LOCAL_ENTRY, CLOUD_ENTRY], "cloud"),
    );
    expect(outcome).toMatchObject({ kind: "ok", result: { engine: "cloud" } });
    expect(h.localChats).toHaveLength(0);
  });
});

describe("runEngine routed: the posted reason and missing note of a failed call (C7)", () => {
  it.each([
    [
      "(a) local host permission missing",
      { settings: REMOTE_LOCAL_SETTINGS, grants: () => false, key: false },
      [LOCAL_ENTRY],
      "local",
      { reason: "no_engine", missing: "local_permission" },
    ],
    [
      "(c) cloud host permission missing while the local server is down",
      {
        localDown: true,
        grants: (origin: string) => !origin.includes("cloud.test"),
      },
      [LOCAL_ENTRY, CLOUD_ENTRY],
      "local",
      { reason: "permission_missing", missing: "permission" },
    ],
    [
      "(d) local server down and no cloud key",
      { localDown: true, key: false },
      [LOCAL_ENTRY, CLOUD_ENTRY],
      "local",
      { reason: "no_engine", missing: "both" },
    ],
    [
      "(e) no cloud key and no local entry",
      { key: false },
      [CLOUD_ENTRY],
      "cloud",
      { reason: "no_key", missing: "cloud" },
    ],
    [
      "(f) only a local entry and its server down",
      { localDown: true },
      [LOCAL_ENTRY],
      "local",
      { reason: "local_unreachable", missing: "local" },
    ],
    [
      "(g) no entry could be tried",
      {},
      [],
      "local",
      { reason: "no_engine", missing: "both" },
    ],
    [
      "(h) local model reached and failed with no cloud key",
      { localStatus: 401, key: false },
      [LOCAL_ENTRY],
      "local",
      { reason: "model_error", missing: undefined },
    ],
    [
      "(i) cloud failure with a key",
      { cloudStatus: 500 },
      [CLOUD_ENTRY],
      "cloud",
      { reason: "cloud_error", missing: undefined },
    ],
  ] as const)("%s", async (_name, options, entries, target, expected) => {
    const h = await harness(options);
    const outcome = await runEngine(
      target,
      textRequest(),
      h.deps,
      call(entries, target),
    );
    expect(outcome).toMatchObject({ kind: "failure", reason: expected.reason });
    if (expected.missing === undefined)
      expect(outcome).not.toHaveProperty("missing");
    else expect(outcome).toMatchObject({ missing: expected.missing });
  });

  it("(b) images with no cloud key gives no_engine and the images note", async () => {
    const h = await harness({ key: false });
    const outcome = await runEngine(
      "local",
      imageRequest(),
      h.deps,
      call([LOCAL_ENTRY], "local"),
    );
    expect(outcome).toEqual({
      kind: "failure",
      reason: "no_engine",
      missing: "images",
      attempts: [],
    });
    expect(h.localChats).toHaveLength(0);
  });

  it("(c) a list whose every entry cannot read images gives no_engine and the images note", async () => {
    const h = await harness({ key: false });
    await seedSetups(h.storage, "cloud-model", CLOUD_BASE);
    await saveEntryTraits(h.storage, "quick", SETUP_ID, "cloud-model", {
      limitField: "max_tokens",
      readsImages: false,
    });
    const outcome = await runEngine(
      "cloud",
      { ...imageRequest(), target: "cloud" },
      h.deps,
      call([CLOUD_ENTRY], "cloud"),
    );
    expect(outcome).toEqual({
      kind: "failure",
      reason: "no_engine",
      missing: "images",
      attempts: [],
    });
    expect(h.cloudRequests()).toBe(0);
  });
});

describe("runEngine routed: a failed call writes no lastEngine and no modelFallback (C8)", () => {
  it("writes only the failed answered-by record when the local model listed no chosen model and the cloud fails", async () => {
    const h = await harness({
      localStatus: 500,
      cloudStatus: 500,
      models: ["kata-l"],
      settings: {
        ...DEFAULT_LOCAL_MODEL_SETTINGS,
        models: { ...defaultModelTable(), tag: "kata-m" },
      },
    });
    const before = h.storage.writes.length;
    const outcome = await runEngine(
      "local",
      textRequest(),
      h.deps,
      call([LOCAL_ENTRY, CLOUD_ENTRY], "local"),
    );
    expect(outcome).toMatchObject({ kind: "failure" });
    // The cloud setup was tried and failed: its failed record is written; no lastEngine, no modelFallback.
    expect(h.storage.writes.slice(before)).toEqual(["answeredBy.quick"]);
  });
});
