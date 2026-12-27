import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import { type RelayDeps, relayPass } from "../src/relayLoop";
import { saveCloudKey } from "../src/cloudKey";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings } from "../src/localModel";
import type { EngineName, NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";
import type { Session } from "../src/types";
import { fakeCoreFetch } from "./helpers/coreMocks";

const CORE = "http://core.test";
const CLOUD_BASE = "https://cloud.test/v1";
const SESSION: Session = { baseUrl: CORE };
const LEASE = "2026-12-09T10:00:00+00:00";

/** A 204 answer: no call waits, or a post was accepted. */
const NO_CONTENT = () => new Response(null, { status: 204 });

/** True when the URL has the same origin (scheme, host, port) as the base. A prefix match would accept look-alike hosts. */
function sameOrigin(url: string, base: string): boolean {
  return new URL(url).origin === new URL(base).origin;
}

// Synthetic cloud key, built from parts so the source holds no literal key.
const KEY_MARKER = "sk-test-" + "cloudkeyleak";
// Built from parts so the source holds no literal secret; scanSecrets finds the joined value.
const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;

/** One request the fake fetch received: URL, method, the two auth headers and the body. */
interface Sent {
  url: string;
  method: string;
  authorization: string | null;
  apiKeyHeader: string | null;
  body: string | undefined;
}

/** One leased call the fake core holds: the target it asks for and the user text of its request. */
interface Queued {
  target: EngineName;
  user: string;
}

interface Scenario {
  queue: Queued[];
  cloudKey: boolean;
  cloudStatus?: number;
}

interface Run {
  pass: string;
  sent: Sent[];
  logged: unknown[][];
}

/** In-memory storage area: the cloud key and the local settings live here. */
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

/** A neutral request for a target; the user text can carry a secret. */
function neutral(target: EngineName, user: string): NeutralRequest {
  return { v: 2, target, task_class: "test", system: "system", user, images: [], temperature: null, max_tokens: 10 };
}

/**
 * The one fake fetch both the core client and the engine use. Core URLs answer GET /relay/next with the
 * oldest queued call for the asked targets (204 when none) and 204 to every POST. Cloud URLs answer a
 * chat completion, or cloudStatus when it is not 200. Every call is recorded before it is answered.
 * The core side is a typed fakeCoreFetch; only the cloud side is hand-built here.
 */
function routedFetch(queue: Queued[], cloudStatus: number, sent: Sent[]) {
  const pending = [...queue];
  const core = fakeCoreFetch({
    "GET /relay/next": ({ url }) => {
      const wanted = url.searchParams.getAll("target");
      const index = pending.findIndex((call) => wanted.includes(call.target));
      if (index === -1) return NO_CONTENT();
      const [call] = pending.splice(index, 1);
      const target = call?.target ?? "local";
      return {
        id: 7,
        kind: target === "cloud" ? "relay.cloud" : "relay.chat",
        lease_expires_at: LEASE,
        request: JSON.stringify(neutral(target, call?.user ?? "hello")),
      };
    },
    "POST /relay/{job_id}/result": NO_CONTENT,
    "POST /relay/{job_id}/fail": NO_CONTENT,
  });
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    sent.push({
      url,
      method: init?.method ?? "GET",
      authorization: headers.get("Authorization"),
      apiKeyHeader: headers.get("x-api-key"),
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    if (sameOrigin(url, CLOUD_BASE)) {
      if (cloudStatus !== 200) return new Response("denied", { status: cloudStatus });
      return Response.json({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
    }
    if (!sameOrigin(url, CORE)) return new Response(null, { status: 500 });
    return core(input, init);
  };
}

/** Runs one relay pass against the fake fetch and records what the console printed. */
async function runPass(scenario: Scenario): Promise<Run> {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
  if (scenario.cloudKey) await saveCloudKey(storage, KEY_MARKER, CLOUD_BASE, { kind: "openai", model: "cloud-model" });
  const sent: Sent[] = [];
  const fetchImpl = routedFetch(scenario.queue, scenario.cloudStatus ?? 200, sent);
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  const deps: RelayDeps = {
    signedInSession: async () => SESSION,
    relayFor: (baseUrl) => relayApi(new CoreClient({ baseUrl, auth, timeoutMs: 1000, fetchImpl })),
    engine: {
      fetch: fetchImpl,
      storage,
      permissions: { contains: async () => true },
      clock: { now: () => 1000 },
      cache: { model: {} },
    },
  };
  const logged: unknown[][] = [];
  for (const method of CONSOLE_METHODS) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(args);
    });
  }
  const pass = await relayPass(deps);
  return { pass, sent, logged };
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** Every request that reached the core: the URL of GET /relay/next and of each POST. */
function coreCalls(sent: Sent[]): Sent[] {
  return sent.filter((s) => sameOrigin(s.url, CORE));
}

/** Every request that reached the cloud adapter host. */
function cloudCalls(sent: Sent[]): Sent[] {
  return sent.filter((s) => sameOrigin(s.url, CLOUD_BASE));
}

/** The POST calls the core saw: the URL and the parsed JSON body. */
function corePosts(sent: Sent[]): Array<{ url: string; body: unknown }> {
  return coreCalls(sent)
    .filter((s) => s.method === "POST")
    .map((s) => {
      const body: unknown = JSON.parse(String(s.body));
      return { url: s.url, body };
    });
}

/** Asserts the cloud key is in no URL, header or body of any core-bound request. */
function expectNoKeyInCoreTraffic(sent: Sent[]): void {
  for (const call of coreCalls(sent)) expect(JSON.stringify(call)).not.toContain(KEY_MARKER);
}

/** Asserts the console printed nothing that carries the cloud key. */
function expectNoKeyInConsole(logged: unknown[][]): void {
  expect(JSON.stringify(logged)).not.toContain(KEY_MARKER);
}

describe("cloud key never reaches the core", () => {
  it("sends the key only in the Authorization header of the cloud call", async () => {
    // Arrange, Act
    const run = await runPass({ queue: [{ target: "cloud", user: "hello" }], cloudKey: true });
    // Assert
    expect(run.pass).toBe("served");
    const [cloud] = cloudCalls(run.sent);
    expect(cloud).toBeDefined();
    expect(cloud?.authorization).toContain(KEY_MARKER);
    expect(cloud?.url).not.toContain(KEY_MARKER);
    expect(cloud?.body ?? "").not.toContain(KEY_MARKER);
    expectNoKeyInCoreTraffic(run.sent);
    expectNoKeyInConsole(run.logged);
  });

  it("posts a result with engine and usage and no key, base URL or provider host", async () => {
    // Arrange, Act
    const run = await runPass({ queue: [{ target: "cloud", user: "hello" }], cloudKey: true });
    // Assert
    const [result] = corePosts(run.sent);
    expect(result?.body).toEqual({ result: { v: 2, engine: "cloud", text: "answer", usage: { input_tokens: 3, output_tokens: 4, model: "cloud-model" } } });
    const posted = JSON.stringify(result?.body);
    expect(posted).not.toContain(KEY_MARKER);
    expect(posted).not.toContain("cloud.test");
    expectNoKeyInConsole(run.logged);
  });

  it("posts key_rejected when the cloud answers 401, and the key reaches only the cloud call", async () => {
    // Arrange, Act
    const run = await runPass({ queue: [{ target: "cloud", user: "hello" }], cloudKey: true, cloudStatus: 401 });
    // Assert
    expect(cloudCalls(run.sent)).toHaveLength(1);
    expect(corePosts(run.sent).map((p) => p.body)).toEqual([{ reason: "key_rejected" }]);
    expectNoKeyInCoreTraffic(run.sent);
    expectNoKeyInConsole(run.logged);
  });

  it("posts secret_blocked and makes no cloud request, so the key goes nowhere", async () => {
    // Arrange, Act
    const run = await runPass({ queue: [{ target: "cloud", user: AWS_KEY }], cloudKey: true });
    // Assert
    expect(cloudCalls(run.sent)).toHaveLength(0);
    expect(corePosts(run.sent).map((p) => p.body)).toEqual([
      { reason: "secret_blocked", rule: "aws_access_key", found_in: "user" },
    ]);
    expectNoKeyInCoreTraffic(run.sent);
    expectNoKeyInConsole(run.logged);
  });

  it("posts no_engine with no cloud request when no key is stored", async () => {
    // Arrange, Act
    const run = await runPass({ queue: [{ target: "cloud", user: "hello" }], cloudKey: false });
    // Assert
    expect(cloudCalls(run.sent)).toHaveLength(0);
    expect(corePosts(run.sent).map((p) => p.body)).toEqual([{ reason: "no_engine" }]);
    expectNoKeyInCoreTraffic(run.sent);
    expectNoKeyInConsole(run.logged);
  });
});
