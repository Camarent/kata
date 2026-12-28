import { describe, expect, it, vi } from "vitest";
import { saveCloudKey } from "../src/cloudKey";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  saveLocalModelSettings,
} from "../src/localModel";
import type { NeutralRequest } from "../src/neutral";
import { type RelayDeps, relayPass } from "../src/relayLoop";
import type { StorageArea } from "../src/tokenStore";
import type { Session } from "../src/types";

const CORE = "http://core.test";
const CLOUD_BASE = "https://cloud.test/v1";
const SESSION: Session = { baseUrl: CORE };
const LEASE = "2026-12-09T10:00:00+00:00";

/** The chain the core sends: the local tier kata-m first, then the cloud tier mid. */
const ROUTE = {
  entries: [
    { tier: "kata-m", engine: "local", model: "kata-m", deadline_ms: 5000 },
    { tier: "mid", engine: "cloud", model: "cloud-model", deadline_ms: 5000 },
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

/** Relay deps over a fake core; the cloud host always answers, the local host answers with localFetch. */
async function harness(
  body: Record<string, unknown>,
  localFetch: (input: RequestInfo | URL) => Promise<Response>,
) {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
  await saveCloudKey(storage, "sk-test-key", CLOUD_BASE, {
    kind: "openai",
    model: "cloud-model",
  });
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
        String(input).startsWith(CLOUD_BASE) ? chatAnswer() : localFetch(input),
      storage,
      permissions: { contains: async () => true },
      clock: { now: () => 1000 },
      cache: { model: {} },
    },
  };
  return { deps, core };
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

describe("relayPass keeps the legacy order for a leased call without a route", () => {
  it("posts the local answer with no attempts key", async () => {
    // Arrange
    const { deps, core } = await harness(
      {
        id: 7,
        lease_expires_at: LEASE,
        request: JSON.stringify(neutral("local")),
      },
      answeringLocal,
    );
    // Act
    await relayPass(deps);
    // Assert
    const posted = postedBodies(core.sent);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ result: { engine: "local" } });
    expect(posted[0]).not.toHaveProperty("attempts");
  });
});
