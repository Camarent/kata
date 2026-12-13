import { describe, expect, it, vi } from "vitest";
import { createBackend } from "../src/backgroundBackend";
import type { ChromeLike } from "../src/messages";
import type { StorageArea } from "../src/tokenStore";
import { DEFAULT_RULES } from "../src/examModeReader";
import { EXAM_RULES_KEY } from "../src/examModeRules";

const BASE_URL = "https://core.test";
const FLAG_KEY = "kata.examMode";
const SESSION_KEY = "kata.session";
/** Start time of the fake session: now, so the 60 s idle timeout has not passed in the tests. */
const STARTED = new Date().toISOString();

/** The core's SessionOut for session 7, as the start call answers it. */
const SESSION = {
  id: 7,
  site_host: "example.test",
  started_at: STARTED,
  last_activity_at: STARTED,
  ended_at: null,
  end_reason: null,
  result_date: null,
  passed: null,
  score: null,
  picked_topic_ids: [],
  idle_timeout_seconds: 60,
};

/** In-memory stand-in for chrome.storage.local. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea {
  const items = new Map<string, unknown>(Object.entries(initial));
  return {
    async get(key) {
      return items.has(key) ? { [key]: items.get(key) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/** One rule in the core's rules file, with the selectors the reader uses. */
const RULE = { id: "served", container: ".served-group", option: ".served-option", question: "h2", picked: "checked" };
const RULES_FILE = { version: 1, rules: [RULE] };

/** Fake core: starts session 7; `endStatus` is the answer to any end call, `rulesReply` to the rules route. */
function coreFetch(endStatus = 200, rulesReply: () => Response = () => json(RULES_FILE)) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "POST" && url === `${BASE_URL}/exam-mode/sessions`) return json(SESSION);
    if (method === "GET" && url === `${BASE_URL}/exam-mode/rules`) return rulesReply();
    if (method === "POST" && url.endsWith("/end")) {
      return endStatus === 200 ? json({ ...SESSION, ended_at: STARTED }) : json({ detail: "ended" }, endStatus);
    }
    if (method === "GET" && url.endsWith("/proposals")) return json([]);
    return json({ detail: "not in fake" }, 404);
  });
}

/** Backend over a signed-in session, with the exam flag stored in `area`. */
function backendWith(fetchImpl: ReturnType<typeof coreFetch>, flag?: unknown) {
  const area = memoryArea({
    [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
    ...(flag === undefined ? {} : { [FLAG_KEY]: flag }),
  });
  const api = {} as unknown as ChromeLike;
  const backend = createBackend(api, area, fetchImpl as unknown as typeof fetch);
  return { backend, area };
}

const urlsCalled = (fetchImpl: ReturnType<typeof coreFetch>): string[] =>
  fetchImpl.mock.calls.map((call) => String(call[0]));

describe("background exam mode", () => {
  it("start fetches the rules route once and stores the rules it serves under the rules key", async () => {
    const fetchImpl = coreFetch();
    const { backend, area } = backendWith(fetchImpl);

    await backend.examModeStart("example.test");

    const rulesCalls = urlsCalled(fetchImpl).filter((url) => url.endsWith("/exam-mode/rules"));
    expect(rulesCalls).toEqual([`${BASE_URL}/exam-mode/rules`]);
    expect(await area.get(EXAM_RULES_KEY)).toEqual({ [EXAM_RULES_KEY]: [RULE] });
  });

  it("a 503 rules reply stores the bundled default rules", async () => {
    const fetchImpl = coreFetch(200, () => json({ detail: "rules unavailable" }, 503));
    const { backend, area } = backendWith(fetchImpl);

    await backend.examModeStart("example.test");

    expect(await area.get(EXAM_RULES_KEY)).toEqual({ [EXAM_RULES_KEY]: DEFAULT_RULES });
  });

  it("a rules file with no valid rule stores the bundled default rules", async () => {
    const fetchImpl = coreFetch(200, () => json({ version: 1, rules: [] }));
    const { backend, area } = backendWith(fetchImpl);

    await backend.examModeStart("example.test");

    expect(await area.get(EXAM_RULES_KEY)).toEqual({ [EXAM_RULES_KEY]: DEFAULT_RULES });
  });

  it("with exam mode off, state and end make no rules fetch", async () => {
    const fetchImpl = coreFetch();
    const { backend } = backendWith(fetchImpl);

    expect(await backend.examModeState()).toBeNull();
    await backend.examModeEnd();

    expect(urlsCalled(fetchImpl)).toEqual([]);
  });

  it("start stores the flag from the core reply and reads it back as on", async () => {
    const fetchImpl = coreFetch();
    const { backend, area } = backendWith(fetchImpl);

    await backend.examModeStart("example.test");

    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]?.body));
    expect(body).toEqual({ site_host: "example.test" });
    expect(await area.get(FLAG_KEY)).toEqual({
      [FLAG_KEY]: {
        sessionId: "7",
        startedAt: Date.parse(STARTED),
        lastActivityAt: Date.parse(STARTED),
        idleTimeoutSeconds: 60,
      },
    });
    expect(await backend.examModeState()).toMatchObject({ sessionId: "7", idleTimeoutSeconds: 60 });
  });

  it("end ends the core session and clears the flag", async () => {
    const fetchImpl = coreFetch();
    const { backend, area } = backendWith(fetchImpl);
    await backend.examModeStart();

    await backend.examModeEnd();

    expect(urlsCalled(fetchImpl)).toContain(`${BASE_URL}/exam-mode/sessions/7/end`);
    expect(await area.get(FLAG_KEY)).toEqual({});
    expect(await backend.examModeState()).toBeNull();
  });

  it("an expired flag clears itself and ends the session once", async () => {
    const fetchImpl = coreFetch();
    const { backend, area } = backendWith(fetchImpl, {
      sessionId: "9",
      startedAt: 0,
      lastActivityAt: 0,
      idleTimeoutSeconds: 60,
    });

    expect(await backend.examModeState()).toBeNull();
    expect(await area.get(FLAG_KEY)).toEqual({});
    expect(await backend.examModeState()).toBeNull();

    const endCalls = urlsCalled(fetchImpl).filter((url) => url.endsWith("/exam-mode/sessions/9/end"));
    expect(endCalls).toHaveLength(1);
  });

  it("proposals after an idle expiry read the session that expired", async () => {
    const fetchImpl = coreFetch();
    const { backend } = backendWith(fetchImpl, {
      sessionId: "9",
      startedAt: 0,
      lastActivityAt: 0,
      idleTimeoutSeconds: 60,
    });
    await backend.examModeState();

    await expect(backend.examModeProposals()).resolves.toEqual([]);

    expect(urlsCalled(fetchImpl)).toContain(`${BASE_URL}/exam-mode/sessions/9/proposals`);
  });

  it("an expired flag stays when the core end fails, and the next call retries the end", async () => {
    const fetchImpl = coreFetch(500);
    const { backend, area } = backendWith(fetchImpl, {
      sessionId: "9",
      startedAt: 0,
      lastActivityAt: 0,
      idleTimeoutSeconds: 60,
    });

    await expect(backend.examModeState()).rejects.toThrow();
    expect(await area.get(FLAG_KEY)).toEqual({ [FLAG_KEY]: expect.objectContaining({ sessionId: "9" }) });

    await expect(backend.examModeState()).rejects.toThrow();

    const endCalls = urlsCalled(fetchImpl).filter((url) => url.endsWith("/exam-mode/sessions/9/end"));
    expect(endCalls).toHaveLength(2);
  });

  it("a 409 on end counts as ended and still clears the flag", async () => {
    const fetchImpl = coreFetch(409);
    const { backend, area } = backendWith(fetchImpl);
    await backend.examModeStart();

    await expect(backend.examModeEnd()).resolves.toBeUndefined();

    expect(await area.get(FLAG_KEY)).toEqual({});
    expect(await backend.examModeState()).toBeNull();
  });

  it("proposals after end read the session that was ended", async () => {
    const fetchImpl = coreFetch();
    const { backend } = backendWith(fetchImpl);
    await backend.examModeStart();
    await backend.examModeEnd();

    await expect(backend.examModeProposals()).resolves.toEqual([]);

    expect(urlsCalled(fetchImpl)).toContain(`${BASE_URL}/exam-mode/sessions/7/proposals`);
  });
});
