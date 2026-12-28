import { describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import { type RelayDeps, relayPass, startRelayLoop } from "../src/relayLoop";
import { LEVEL_ROUTE, seedSetups } from "./routeSetups";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings } from "../src/localModel";
import { loadEngineMissing } from "../src/engineStatus";
import { loadScanUsage } from "../src/scanUsage";
import type { EngineName, NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";
import type { Session } from "../src/types";

const CORE = "http://core.test";
const CLOUD_BASE = "https://cloud.test/v1";
const SESSION: Session = { baseUrl: CORE };
const LEASE = "2026-12-09T10:00:00+00:00";

// Built from parts so the source holds no literal secret; scanSecrets finds the joined value.
const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";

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

/** One request the fake core received. */
interface Sent {
  url: string;
  method: string;
  auth: string | null;
  body: string | undefined;
}

/** One leased call the fake core holds: the target it asks for and the body GET /relay/next returns. */
interface Queued {
  target: EngineName;
  body: Record<string, unknown>;
}

/** A neutral request for a target; the user text can carry a secret. */
function neutral(target: EngineName, user = "hello"): NeutralRequest {
  return { v: 2, target, task_class: "test", system: "system", user, images: [], temperature: null, max_tokens: 10 };
}

/** A call the core queues for a target. */
function queuedCall(target: EngineName, user?: string): Queued {
  return { target, body: { id: 7, lease_expires_at: LEASE, request: JSON.stringify(neutral(target, user)), route: LEVEL_ROUTE } };
}

/**
 * Fake core: GET /relay/next answers the oldest queued call whose target is one of the targets the
 * request asks for (204 when none), and every POST answers 204 (413 for a result when resultStatus is 413).
 */
function fakeCore(queue: Queued[], resultStatus = 204) {
  const sent: Sent[] = [];
  const pending = [...queue];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    sent.push({
      url,
      method: init?.method ?? "GET",
      auth: new Headers(init?.headers).get("Authorization"),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const parsed = new URL(url);
    if (parsed.pathname === "/relay/next") {
      const wanted = parsed.searchParams.getAll("target");
      const index = pending.findIndex((call) => wanted.includes(call.target));
      if (index === -1) return new Response(null, { status: 204 });
      const [call] = pending.splice(index, 1);
      return Response.json(call?.body);
    }
    const isResult = parsed.pathname.endsWith("/result");
    return new Response(null, { status: isResult ? resultStatus : 204 });
  });
  return { fetchImpl, sent };
}

/** A chat answer in the OpenAI-compatible shape both engines read. */
function chatAnswer(): Response {
  return Response.json({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
}

/**
 * Fake engine fetch: the local server lists one model and answers chat (or fails with localStatus);
 * the cloud base answers chat. Each URL is recorded so a test can tell which engine was called.
 */
function engineFetch(urls: string[], localStatus = 200, localIds: string[] = ["local-model"]): (input: RequestInfo | URL) => Promise<Response> {
  return (input) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith("/v1/models")) return Promise.resolve(Response.json({ data: localIds.map((id) => ({ id })) }));
    if (url.startsWith(CLOUD_BASE)) return Promise.resolve(chatAnswer());
    return Promise.resolve(localStatus === 200 ? chatAnswer() : new Response("error", { status: localStatus }));
  };
}

interface Options {
  localOn?: boolean;
  cloudKey?: boolean;
  queue?: Queued[];
  resultStatus?: number;
  localStatus?: number;
  signedIn?: boolean;
}

/** Relay deps over a fake core and a fake engine: storage holds the local settings and the cloud key. */
async function harness(options: Options = {}) {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
  if (options.cloudKey ?? false) await seedSetups(storage, "cloud-model", CLOUD_BASE);
  const core = fakeCore(options.queue ?? [], options.resultStatus);
  const engineUrls: string[] = [];
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  const deps: RelayDeps = {
    signedInSession: async () => (options.signedIn === false ? null : SESSION),
    relayFor: (baseUrl) => relayApi(new CoreClient({ baseUrl, auth, timeoutMs: 1000, fetchImpl: core.fetchImpl })),
    engine: {
      fetch: engineFetch(engineUrls, options.localStatus, options.localOn === false ? [] : ["local-model"]),
      storage,
      permissions: { contains: async () => true },
      clock: { now: () => 1000 },
      cache: { model: {} },
    },
  };
  return { deps, core, engineUrls };
}

/** The POST calls the core saw: the URL and the parsed JSON body. */
function posts(sent: Sent[]): Array<{ url: string; body: unknown }> {
  return sent
    .filter((s) => s.method === "POST")
    .map((s) => {
      const body: unknown = JSON.parse(String(s.body));
      return { url: s.url, body };
    });
}

describe("relayPass answers a leased call through the engine chooser", () => {
  it("posts a local result with engine local for a local-target call", async () => {
    // Arrange
    const { deps, core } = await harness({ localOn: true, queue: [queuedCall("local")] });
    // Act
    const pass = await relayPass(deps);
    // Assert
    expect(pass).toBe("served");
    expect(posts(core.sent)).toEqual([
      { url: `${CORE}/relay/7/result?lease_expires_at=2026-12-09T10%3A00%3A00%2B00%3A00`, body: { result: { v: 2, engine: "local", text: "answer", usage: { input_tokens: 3, output_tokens: 4, model: "local-model" } }, attempts: [] } },
    ]);
  });

  it("answers a cloud-target call through the cloud when a key is stored", async () => {
    // Arrange
    const { deps, core } = await harness({ localOn: false, cloudKey: true, queue: [queuedCall("cloud")] });
    // Act
    await relayPass(deps);
    // Assert
    const [result] = posts(core.sent);
    expect(result?.body).toMatchObject({ result: { engine: "cloud", text: "answer" } });
  });

  it("posts no_engine when neither engine is usable", async () => {
    // Arrange
    const { deps, core } = await harness({ localOn: false, cloudKey: false, queue: [queuedCall("local")] });
    // Act
    await relayPass(deps);
    // Assert
    expect(posts(core.sent)).toEqual([
      { url: `${CORE}/relay/7/fail?lease_expires_at=2026-12-09T10%3A00%3A00%2B00%3A00`, body: { reason: "no_engine", attempts: [{ tier: "kata-l", reason: "local_unreachable" }, { tier: "low", reason: "no_key" }] } },
    ]);
  });

  it("posts secret_blocked and makes no cloud request when a cloud request carries a secret", async () => {
    // Arrange
    const { deps, core, engineUrls } = await harness({
      localOn: false,
      cloudKey: true,
      queue: [queuedCall("cloud", `key ${AWS_KEY}`)],
    });
    // Act
    await relayPass(deps);
    // Assert
    expect(posts(core.sent)[0]?.body).toEqual({ reason: "secret_blocked", rule: "aws_access_key", found_in: "user", attempts: [] });
    expect(engineUrls.some((url) => url.startsWith(CLOUD_BASE))).toBe(false);
  });

  it("posts a model_error failure when the local model is down and no cloud key is stored", async () => {
    // Arrange
    const { deps, core } = await harness({ localOn: true, localStatus: 500, queue: [queuedCall("local")] });
    // Act
    await relayPass(deps);
    // Assert
    expect(posts(core.sent)[0]?.body).toEqual({ reason: "model_error", attempts: [{ tier: "kata-l", reason: "model_error" }, { tier: "low", reason: "no_key" }] });
  });

  it("saves the missing note both when neither engine is usable", async () => {
    // Arrange: local off and no cloud key, so no engine can answer.
    const { deps } = await harness({ localOn: false, cloudKey: false, queue: [queuedCall("local")] });
    // Act
    await relayPass(deps);
    // Assert
    expect(await loadEngineMissing(deps.engine.storage)).toBe("both");
  });

  it("adds an answered call's usage to the scan usage totals", async () => {
    // Arrange: the local engine answers with usage 3 input and 4 output tokens.
    const { deps } = await harness({ localOn: true, queue: [queuedCall("local")] });
    // Act
    await relayPass(deps);
    // Assert
    expect(await loadScanUsage(deps.engine.storage)).toEqual({ calls: 1, inputTokens: 3, outputTokens: 4 });
  });

  it("adds no scan usage when no engine answers the call", async () => {
    // Arrange: local off and no cloud key, so the call fails and no model answers.
    const { deps } = await harness({ localOn: false, cloudKey: false, queue: [queuedCall("local")] });
    // Act
    await relayPass(deps);
    // Assert
    expect(await loadScanUsage(deps.engine.storage)).toEqual({ calls: 0, inputTokens: 0, outputTokens: 0 });
  });

  it("posts refused when the core refuses the result as over its cap", async () => {
    // Arrange
    const { deps, core } = await harness({ localOn: true, resultStatus: 413, queue: [queuedCall("local")] });
    // Act
    await relayPass(deps);
    // Assert
    // The result POST comes first (the core refuses it with 413), then the refused failure.
    expect(posts(core.sent)[1]?.body).toEqual({ reason: "refused", attempts: [] });
  });

  it("posts model_error when the core rejects the result with a 422", async () => {
    // Arrange
    const { deps, core } = await harness({ localOn: true, resultStatus: 422, queue: [queuedCall("local")] });
    // Act
    const pass = await relayPass(deps);
    // Assert
    expect(pass).toBe("served");
    expect(posts(core.sent)[1]?.body).toEqual({ reason: "model_error" });
  });

  it("rethrows a 409 lease conflict and posts no failure", async () => {
    // Arrange
    const { deps, core } = await harness({ localOn: true, resultStatus: 409, queue: [queuedCall("local")] });
    // Act and assert
    await expect(relayPass(deps)).rejects.toMatchObject({ status: 409 });
    expect(posts(core.sent)).toHaveLength(1);
  });

  it("rethrows a 500 and posts no failure", async () => {
    // Arrange
    const { deps, core } = await harness({ localOn: true, resultStatus: 500, queue: [queuedCall("local")] });
    // Act and assert
    await expect(relayPass(deps)).rejects.toMatchObject({ status: 500 });
    expect(posts(core.sent)).toHaveLength(1);
  });
});

describe("relayPass asks the core for both targets", () => {
  it("polls the core with target local, target cloud and format 2 on every pass", async () => {
    // Arrange
    const { deps, core } = await harness({ localOn: false, cloudKey: false });
    // Act
    await relayPass(deps);
    // Assert
    expect(core.sent[0]?.url).toBe(`${CORE}/relay/next?target=local&target=cloud&format=2`);
  });
});

describe("relayPass sign-out and idle", () => {
  it("makes no core call and reports signed-out when signed out", async () => {
    // Arrange
    const { deps, core } = await harness({ signedIn: false });
    // Act
    const pass = await relayPass(deps);
    // Assert
    expect(pass).toBe("signed-out");
    expect(core.sent).toEqual([]);
  });

  it("reports idle and posts nothing when no call waits", async () => {
    // Arrange
    const { deps, core } = await harness({ queue: [] });
    // Act
    const pass = await relayPass(deps);
    // Assert
    expect(pass).toBe("idle");
    expect(posts(core.sent)).toEqual([]);
  });
});

describe("startRelayLoop", () => {
  it("ends at sign-out without another core call", async () => {
    // Arrange
    const { deps, core } = await harness({ signedIn: false });
    // Act
    const loop = startRelayLoop(deps, 3000, () => undefined, () => Promise.resolve(1));
    // Assert
    await vi.waitFor(() => expect(loop.isRunning()).toBe(false));
    expect(core.sent).toEqual([]);
  });
});
