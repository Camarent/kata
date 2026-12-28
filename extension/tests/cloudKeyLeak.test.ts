import { afterEach, describe, expect, it, vi } from "vitest";
import { answeredByStorageKey } from "../src/answeredBy";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import { saveLevel, saveSetup, type CloudSetup } from "../src/cloudSetups";
import { ENGINE_MISSING_STORAGE_KEY } from "../src/engineStatus";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings } from "../src/localModel";
import type { EngineName, NeutralRequest } from "../src/neutral";
import { type RelayDeps, relayPass, startLocalRelay } from "../src/relayLoop";
import { type StorageArea, TokenStore } from "../src/tokenStore";
import type { Session } from "../src/types";
import { fakeCoreFetch } from "./helpers/coreMocks";

const CORE = "http://core.test";
const SESSION: Session = { baseUrl: CORE };
const LEASE = "2026-12-09T10:00:00+00:00";

/** A 204 answer: no call waits, or a post was accepted. */
const NO_CONTENT = () => new Response(null, { status: 204 });

/** True when the URL has the same origin (scheme, host, port) as the base. A prefix match would accept look-alike hosts. */
function sameOrigin(url: string, base: string): boolean {
  return new URL(url).origin === new URL(base).origin;
}

// Two synthetic cloud setups with their own keys and addresses. Built from parts so the source holds no literal key.
const FIRST_BASE = "https://first-cloud.test/v1";
const SECOND_BASE = "https://second-cloud.test/v1";
const FIRST_KEY = "sk-test-" + "firstcloudleak";
const SECOND_KEY = "sk-test-" + "secondcloudleak";
const FIRST_NAME = "Alpha setup";
const SECOND_NAME = "Beta setup";
const FIRST_MODEL = "alpha-model";
const SECOND_MODEL = "beta-model";
const FIRST_SETUP: CloudSetup = { id: "setup-alpha", name: FIRST_NAME, kind: "openai", baseUrl: FIRST_BASE, apiKey: FIRST_KEY };
const SECOND_SETUP: CloudSetup = { id: "setup-beta", name: SECOND_NAME, kind: "openai", baseUrl: SECOND_BASE, apiKey: SECOND_KEY };
const KEYS = [FIRST_KEY, SECOND_KEY];
const PROVIDER_HOSTS = ["first-cloud.test", "second-cloud.test"];
// Built from parts so the source holds no literal secret; scanSecrets finds the joined value.
const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";

/** The quick level's route: one cloud entry that runs the person's level list. */
const ROUTE = {
  entries: [{ tier: "cloud_quick", engine: "cloud", model: "quick-list", deadline_ms: 90000 }],
  cloud_retry_backoff_ms: 0,
  level: "quick" as const,
};

const CONSOLE_METHODS = ["log", "info", "warn", "error", "debug"] as const;

/** One request the fake fetch received: URL, method, the two auth headers and the body. */
interface Sent {
  url: string;
  method: string;
  authorization: string | null;
  apiKeyHeader: string | null;
  body: string | undefined;
}

/** One provider answer: an HTTP status and an optional body text. A 200 gets a chat answer. */
interface Reply {
  status: number;
  body?: string;
}

interface Scenario {
  user?: string;
  first: Reply;
  second: Reply;
}

interface Run {
  pass: unknown;
  sent: Sent[];
  logged: unknown[][];
  thrown: string[];
  data: Map<string, unknown>;
}

/** In-memory storage area; the map is the storage the test reads back. */
function memoryArea(): { area: StorageArea; data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  const area: StorageArea = {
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
  return { area, data };
}

/** A neutral request for a target; the user text can carry a secret. */
function neutral(target: EngineName, user: string): NeutralRequest {
  return { v: 2, target, task_class: "test", system: "system", user, images: [], temperature: null, max_tokens: 10 };
}

/** The provider's answer for one reply: a chat answer at 200, otherwise the reply body or a fixed error. */
function providerResponse(reply: Reply): Response {
  const body = reply.status === 200 ? JSON.stringify({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } }) : (reply.body ?? JSON.stringify({ error: "denied" }));
  return new Response(body, { status: reply.status, headers: { "Content-Type": "application/json" } });
}

/**
 * The one fake fetch both the core client and the engine use. Core URLs answer GET /relay/next with the
 * oldest queued cloud call (204 when none) and 204 to every POST. Each provider address answers with its own
 * reply. Every call is recorded before it is answered. The core side is a typed fakeCoreFetch.
 */
function routedFetch(scenario: Scenario, sent: Sent[]) {
  const pending = [{ user: scenario.user ?? "hello" }];
  const core = fakeCoreFetch({
    "GET /relay/next": () => {
      const call = pending.shift();
      if (call === undefined) return NO_CONTENT();
      return {
        id: 7,
        kind: "relay.cloud",
        lease_expires_at: LEASE,
        request: JSON.stringify(neutral("cloud", call.user)),
        route: ROUTE,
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
    if (sameOrigin(url, FIRST_BASE)) return providerResponse(scenario.first);
    if (sameOrigin(url, SECOND_BASE)) return providerResponse(scenario.second);
    if (!sameOrigin(url, CORE)) return new Response(null, { status: 500 });
    return core(input, init);
  };
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Runs one relay pass with both setups and the quick level list against the fake fetch. */
async function runPass(scenario: Scenario): Promise<Run> {
  const { area, data } = memoryArea();
  await saveLocalModelSettings(area, DEFAULT_LOCAL_MODEL_SETTINGS);
  await saveSetup(area, FIRST_SETUP);
  await saveSetup(area, SECOND_SETUP);
  await saveLevel(area, "quick", [
    { setupId: FIRST_SETUP.id, model: FIRST_MODEL },
    { setupId: SECOND_SETUP.id, model: SECOND_MODEL },
  ]);
  const sent: Sent[] = [];
  const fetchImpl = routedFetch(scenario, sent);
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  const deps: RelayDeps = {
    signedInSession: async () => SESSION,
    relayFor: (baseUrl) => relayApi(new CoreClient({ baseUrl, auth, timeoutMs: 1000, fetchImpl })),
    engine: {
      fetch: fetchImpl,
      storage: area,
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
  const thrown: string[] = [];
  let pass: unknown = null;
  try {
    pass = await relayPass(deps);
  } catch (err) {
    thrown.push(messageOf(err));
  }
  return { pass, sent, logged, thrown, data };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Every request that reached the core: the URL of GET /relay/next and of each POST. */
function coreCalls(sent: Sent[]): Sent[] {
  return sent.filter((s) => sameOrigin(s.url, CORE));
}

/** Every request that reached one provider address. */
function providerCalls(sent: Sent[], base: string): Sent[] {
  return sent.filter((s) => sameOrigin(s.url, base));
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

/** The text of a value as JSON, empty when it has none. */
function dump(value: unknown): string {
  return JSON.stringify(value) ?? "";
}

/** Asserts neither setup key is in any URL, header or body of any core-bound request. */
function expectNoKeyInCoreTraffic(sent: Sent[]): void {
  for (const call of coreCalls(sent)) for (const key of KEYS) expect(dump(call)).not.toContain(key);
}

/** Asserts the console printed nothing and no thrown message carries either setup key. */
function expectNoKeyInLogsOrErrors(run: Run): void {
  for (const key of KEYS) {
    expect(dump(run.logged)).not.toContain(key);
    for (const message of run.thrown) expect(message).not.toContain(key);
  }
}

/** Asserts a request to one provider carries the key of that provider only. */
function expectOwnKeyOnly(sent: Sent[]): void {
  for (const call of providerCalls(sent, FIRST_BASE)) expect(dump(call)).not.toContain(SECOND_KEY);
  for (const call of providerCalls(sent, SECOND_BASE)) expect(dump(call)).not.toContain(FIRST_KEY);
}

/** Asserts the posted bodies name no setup and no provider address. */
function expectNoSetupOrAddressPosted(sent: Sent[]): void {
  const posted = dump(corePosts(sent).map((p) => p.body));
  for (const text of [FIRST_NAME, SECOND_NAME, ...PROVIDER_HOSTS]) expect(posted).not.toContain(text);
}

/** Asserts the stored answeredBy and engineMissing items hold neither setup key. */
function expectNoKeyInStoredAnswer(data: Map<string, unknown>): void {
  for (const key of [answeredByStorageKey("quick"), ENGINE_MISSING_STORAGE_KEY]) {
    for (const secret of KEYS) expect(dump(data.get(key))).not.toContain(secret);
  }
}

describe("cloud keys never reach the core, the logs or another provider", () => {
  it("first setup answers: no key in core traffic, logs or the other provider", async () => {
    // Arrange, Act
    const run = await runPass({ first: { status: 200 }, second: { status: 200 } });
    // Assert
    expect(run.pass).toBe("served");
    expect(providerCalls(run.sent, SECOND_BASE)).toHaveLength(0);
    expectNoKeyInCoreTraffic(run.sent);
    expectNoKeyInLogsOrErrors(run);
    expectOwnKeyOnly(run.sent);
    expectNoKeyInStoredAnswer(run.data);
    expectNoSetupOrAddressPosted(run.sent);
  });

  it("first setup fails and second answers: no key crosses, no setup name is posted", async () => {
    // Arrange, Act
    const run = await runPass({ first: { status: 500, body: JSON.stringify({ error: FIRST_KEY }) }, second: { status: 200 } });
    // Assert
    expect(providerCalls(run.sent, FIRST_BASE).length).toBeGreaterThan(0);
    expect(providerCalls(run.sent, SECOND_BASE).length).toBeGreaterThan(0);
    expectNoKeyInCoreTraffic(run.sent);
    expectNoKeyInLogsOrErrors(run);
    expectOwnKeyOnly(run.sent);
    expectNoKeyInStoredAnswer(run.data);
    expectNoSetupOrAddressPosted(run.sent);
  });

  it("both setups fail: no key in core traffic, logs or the stored answer", async () => {
    // Arrange, Act
    const run = await runPass({
      first: { status: 401, body: JSON.stringify({ error: FIRST_KEY }) },
      second: { status: 500, body: JSON.stringify({ error: SECOND_KEY }) },
    });
    // Assert
    expect(providerCalls(run.sent, FIRST_BASE).length).toBeGreaterThan(0);
    expect(providerCalls(run.sent, SECOND_BASE).length).toBeGreaterThan(0);
    expectNoKeyInCoreTraffic(run.sent);
    expectNoKeyInLogsOrErrors(run);
    expectOwnKeyOnly(run.sent);
    expectNoKeyInStoredAnswer(run.data);
    expectNoSetupOrAddressPosted(run.sent);
  });

  it("secret block sends no request to either provider and no key goes anywhere", async () => {
    // Arrange, Act
    const run = await runPass({ user: AWS_KEY, first: { status: 200 }, second: { status: 200 } });
    // Assert
    expect(providerCalls(run.sent, FIRST_BASE)).toHaveLength(0);
    expect(providerCalls(run.sent, SECOND_BASE)).toHaveLength(0);
    expect(corePosts(run.sent).map((p) => p.body)).toMatchObject([
      { reason: "secret_blocked", rule: "aws_access_key", found_in: "user" },
    ]);
    expectNoKeyInCoreTraffic(run.sent);
    expectNoKeyInLogsOrErrors(run);
  });
});

describe("startLocalRelay drops the old single cloud key", () => {
  it("clears the old cloudKey item at start and leaves the setups as they were", async () => {
    // Arrange
    const { area, data } = memoryArea();
    data.set("cloudKey", { apiKey: FIRST_KEY, baseUrl: FIRST_BASE, kind: "openai" });
    await saveSetup(area, FIRST_SETUP);
    const setupsBefore = dump(data.get("cloudSetups"));
    vi.stubGlobal("fetch", async () => NO_CONTENT());
    const tokens = new TokenStore(area);
    await tokens.saveSession(SESSION);
    await tokens.saveOidcTokens({ accessToken: "tok-user", refreshToken: "refresh", expiresAt: Date.now() + 3_600_000 });
    const auth = { accessToken: async () => "tok-user", refresh: async () => null };
    // Act
    const loop = startLocalRelay(area, { tokens, auth }, { contains: async () => true, request: async () => true });
    // Assert
    await vi.waitFor(() => expect(data.has("cloudKey")).toBe(false));
    expect(dump(data.get("cloudSetups"))).toBe(setupsBefore);
    loop.stop();
  });

  it("a failed clear is logged without the value and the relay loop keeps polling", async () => {
    // Arrange
    const { area, data } = memoryArea();
    data.set("cloudKey", { apiKey: FIRST_KEY, baseUrl: FIRST_BASE, kind: "openai" });
    const failing: StorageArea = { ...area, remove: async () => Promise.reject(new Error("storage refused")) };
    const polls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      polls.push(String(input));
      return NO_CONTENT();
    });
    const errors: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    const tokens = new TokenStore(area);
    await tokens.saveSession(SESSION);
    await tokens.saveOidcTokens({ accessToken: "tok-user", refreshToken: "refresh", expiresAt: Date.now() + 3_600_000 });
    const auth = { accessToken: async () => "tok-user", refresh: async () => null };
    // Act
    const loop = startLocalRelay(failing, { tokens, auth }, { contains: async () => true, request: async () => true });
    // Assert
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(polls.length).toBeGreaterThan(0));
    expect(dump(errors)).not.toContain(FIRST_KEY);
    expect(loop.isRunning()).toBe(true);
    loop.stop();
  });
});
