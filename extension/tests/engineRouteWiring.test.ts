import { describe, expect, it, vi } from "vitest";
import { answeredByStorageKey } from "../src/answeredBy";
import { saveCloudKey } from "../src/cloudKey";
import { saveLevel } from "../src/cloudSetups";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  saveLocalModelSettings,
} from "../src/localModel";
import { loadEngineMissing } from "../src/engineStatus";
import type { NeutralRequest } from "../src/neutral";
import { type RelayDeps, relayPass } from "../src/relayLoop";
import type { StorageArea } from "../src/tokenStore";
import type { Session } from "../src/types";
import { seedSetups } from "./routeSetups";

const CORE = "http://core.test";
const CLOUD_BASE = "https://cloud.test/v1";
const SESSION: Session = { baseUrl: CORE };
const LEASE = "2026-12-09T10:00:00+00:00";

/** The chain the core sends: the local tier kata-m first, then the cloud tier mid. */
const ROUTE = {
  entries: [
    { tier: "kata-m", engine: "local", deadline_ms: 5000 },
    { tier: "mid", engine: "cloud", deadline_ms: 5000 },
  ],
  cloud_retry_backoff_ms: 0,
  level: "quick",
};

function neutral(target: "local" | "cloud"): NeutralRequest {
  return {
    v: 2,
    target,
    task_class: "test",
    system: "system",
    user: "hello",
    images: [],
    temperature: null,
    max_tokens: 10,
  };
}

/** In-memory storage for the local settings and the cloud key. */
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

/** Fake core: GET /relay/next answers the one leased call with body (204 after it); every POST answers 204. */
function fakeCore(body: Record<string, unknown>) {
  const sent: Array<{ url: string; method: string; body: unknown }> = [];
  let served = false;
  const fetchImpl = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      const text = typeof init?.body === "string" ? init.body : undefined;
      sent.push({
        url,
        method: init?.method ?? "GET",
        body: text === undefined ? undefined : JSON.parse(text),
      });
      if (new URL(url).pathname !== "/relay/next")
        return new Response(null, { status: 204 });
      if (served) return new Response(null, { status: 204 });
      served = true;
      return Response.json(body);
    },
  );
  return { fetchImpl, sent };
}

/** A chat answer in the OpenAI-compatible shape both engines read. */
function chatAnswer(): Response {
  return Response.json({
    choices: [{ message: { content: "answer" } }],
    usage: { prompt_tokens: 3, completion_tokens: 4 },
  });
}

/** The posts the core saw, in order: the parsed JSON body of each. */
function postedBodies(
  sent: Array<{ method: string; body: unknown }>,
): Record<string, unknown>[] {
  return sent
    .filter((s) => s.method === "POST")
    .map((s) => s.body as Record<string, unknown>);
}

/** Fake local host that refuses every connection. */
function refusingLocal(): Promise<Response> {
  return Promise.reject(new TypeError("fetch failed"));
}

/** Fake local host that lists one model and answers chat. */
function answeringLocal(input: RequestInfo | URL): Promise<Response> {
  if (String(input).endsWith("/v1/models"))
    return Promise.resolve(Response.json({ data: [{ id: "local-model" }] }));
  return Promise.resolve(chatAnswer());
}

/** Fake local host that lists the kata-l model the table names for the test class, and answers chat. */
function answeringKataLocal(input: RequestInfo | URL): Promise<Response> {
  if (String(input).endsWith("/v1/models"))
    return Promise.resolve(Response.json({ data: [{ id: "kata-l" }] }));
  return Promise.resolve(chatAnswer());
}

/** Relay deps over a fake core; the cloud host always answers, the local host answers with localFetch. */
async function harness(
  body: Record<string, unknown>,
  localFetch: (input: RequestInfo | URL) => Promise<Response>,
  cloudFetch: () => Response = chatAnswer,
) {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
  await saveCloudKey(storage, "sk-test-key", CLOUD_BASE, {
    kind: "openai",
    model: "cloud-model",
  });
  await seedSetups(storage, "cloud-model", CLOUD_BASE);
  const core = fakeCore(body);
  const auth = {
    accessToken: async () => "tok-user",
    refresh: async () => null,
  };
  const deps: RelayDeps = {
    signedInSession: async () => SESSION,
    relayFor: (baseUrl) =>
      relayApi(
        new CoreClient({
          baseUrl,
          auth,
          timeoutMs: 1000,
          fetchImpl: core.fetchImpl,
        }),
      ),
    engine: {
      fetch: async (input: RequestInfo | URL) =>
        String(input).startsWith(CLOUD_BASE) ? cloudFetch() : localFetch(input),
      storage,
      permissions: { contains: async () => true },
      clock: { now: () => 1000 },
      cache: { model: {} },
    },
  };
  return { deps, core, storage };
}

describe("relayPass mounts the route runner for a leased call with a route", () => {
  it("answers from the cloud tier and posts kata-m as a local_unreachable attempt", async () => {
    // Arrange
    const { deps, core } = await harness(
      {
        id: 7,
        lease_expires_at: LEASE,
        request: JSON.stringify(neutral("local")),
        route: ROUTE,
      },
      refusingLocal,
    );
    // Act
    const pass = await relayPass(deps);
    // Assert
    expect(pass).toBe("served");
    const posted = postedBodies(core.sent);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      result: { engine: "cloud" },
      attempts: [{ tier: "kata-m", reason: "local_unreachable" }],
    });
  });
});

describe("relayPass stores the answered-by record of the level", () => {
  it("writes the answering setup and model after a cloud answer", async () => {
    // Arrange
    const { deps, storage } = await harness(
      {
        id: 8,
        lease_expires_at: LEASE,
        request: JSON.stringify(neutral("local")),
        route: ROUTE,
      },
      refusingLocal,
    );
    // Act
    await relayPass(deps);
    // Assert
    expect(await storage.get(answeredByStorageKey("quick"))).toEqual({
      [answeredByStorageKey("quick")]: {
        kind: "answered",
        setupName: "Main",
        model: "cloud-model",
        at: 1000,
        because: null,
      },
    });
  });

  it("writes no answered-by record after a local answer", async () => {
    // Arrange
    const { deps, storage } = await harness(
      {
        id: 9,
        lease_expires_at: LEASE,
        request: JSON.stringify(neutral("local")),
        route: ROUTE,
      },
      answeringKataLocal,
    );
    // Act
    await relayPass(deps);
    // Assert
    expect(await storage.get(answeredByStorageKey("quick"))).toEqual({});
  });
});

describe("relayPass writes the answered-by record only for a level that tried a setup", () => {
  const leased = (request: NeutralRequest): Record<string, unknown> => ({
    id: 10,
    lease_expires_at: LEASE,
    request: JSON.stringify(request),
    route: ROUTE,
  });

  it("names each tried setup with its reason when every one failed", async () => {
    const { deps, storage } = await harness(
      leased(neutral("local")),
      refusingLocal,
      () => new Response(null, { status: 500 }),
    );
    await relayPass(deps);
    expect(await storage.get(answeredByStorageKey("quick"))).toEqual({
      [answeredByStorageKey("quick")]: {
        kind: "failed",
        tries: [{ setupName: "Main", model: "cloud-model", reason: "cloud_error" }],
        at: 1000,
      },
    });
  });

  it("writes none after a secret block", async () => {
    const secret = "AKIA" + "ABCDEFGH" + "IJKLMNOP";
    const { deps, core, storage } = await harness(
      leased({ ...neutral("local"), user: secret }),
      refusingLocal,
    );
    await relayPass(deps);
    expect(JSON.stringify(postedBodies(core.sent))).toContain("secret_blocked");
    expect(await storage.get(answeredByStorageKey("quick"))).toEqual({});
  });

  it("writes none with an empty list", async () => {
    const { deps, core, storage } = await harness(leased(neutral("local")), refusingLocal);
    await saveLevel(storage, "quick", []);
    await relayPass(deps);
    expect(postedBodies(core.sent)).toHaveLength(1);
    expect(await storage.get(answeredByStorageKey("quick"))).toEqual({});
  });
});

describe("relayPass fails a leased call without a route", () => {
  it("posts no_engine, saves the note both, sends no model request and writes no answeredBy item", async () => {
    // Arrange
    const modelUrls: string[] = [];
    const { deps, core, storage } = await harness(
      {
        id: 7,
        lease_expires_at: LEASE,
        request: JSON.stringify(neutral("local")),
      },
      (input) => {
        modelUrls.push(String(input));
        return answeringKataLocal(input);
      },
      () => {
        modelUrls.push(CLOUD_BASE);
        return chatAnswer();
      },
    );
    const written = vi.spyOn(storage, "set");
    // Act
    await relayPass(deps);
    // Assert
    expect(postedBodies(core.sent)).toEqual([{ reason: "no_engine", attempts: [] }]);
    expect(await loadEngineMissing(storage)).toBe("both");
    expect(modelUrls).toEqual([]);
    const keys = written.mock.calls.flatMap(([items]) => Object.keys(items));
    expect(keys.filter((key) => key.startsWith("answeredBy."))).toEqual([]);
  });
});
