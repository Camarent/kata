import { describe, expect, it } from "vitest";
import { createBackend } from "../src/backgroundBackend";
import type { ChromeLike } from "../src/messages";
import type { StorageArea } from "../src/tokenStore";
import { DEFAULT_RULES } from "../src/examModeReader";
import { EXAM_RULES_KEY } from "../src/examModeRules";
import { coreReply, fakeCoreFetch, type CoreFetch } from "./helpers/coreMocks";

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

/** One rule in the core's rules file, with the selectors the reader uses. */
const RULE = { id: "served", container: ".served-group", option: ".served-option", question: "h2", picked: "checked" };
/** The core's rule as its schema types it: the reader stores the selectors above and drops `groupBy`. */
const RULES_FILE = { version: 1, rules: [{ ...RULE, groupBy: null }] };

const START_ROUTE = "POST /exam-mode/sessions";
const RULES_ROUTE = "GET /exam-mode/rules";
const END_ROUTE = "POST /exam-mode/sessions/{session_id}/end";
const PROPOSALS_ROUTE = "GET /exam-mode/sessions/{session_id}/proposals";
const PROPOSALS_WHY_ROUTE = "GET /exam-mode/sessions/{session_id}/proposals/why";
const IMPORT_CONFIRM_ROUTE = "POST /exam-mode/import/{ticket}/confirm";

/** Fake core: starts session 7; `endStatus` is the answer to any end call, `rulesReply` to the rules route. */
function coreFetch(endStatus = 200, rulesReply: () => Response = () => coreReply(RULES_ROUTE, RULES_FILE)): CoreFetch {
  return fakeCoreFetch({
    [START_ROUTE]: () => coreReply(START_ROUTE, SESSION),
    [RULES_ROUTE]: rulesReply,
    [END_ROUTE]: () =>
      endStatus === 200
        ? coreReply(END_ROUTE, { ...SESSION, ended_at: STARTED })
        : new Response(JSON.stringify({ detail: "ended" }), { status: endStatus }),
    [PROPOSALS_ROUTE]: () => coreReply(PROPOSALS_ROUTE, []),
    [PROPOSALS_WHY_ROUTE]: () => coreReply(PROPOSALS_WHY_ROUTE, { reason: "no_questions" }),
  });
}

/** Backend over a signed-in session, with the exam flag stored in `area`. */
function backendWith(fetchImpl: CoreFetch, flag?: unknown) {
  const area = memoryArea({
    [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
    ...(flag === undefined ? {} : { [FLAG_KEY]: flag }),
  });
  const api = {} as unknown as ChromeLike;
  const backend = createBackend(api, area, fetchImpl);
  return { backend, area };
}

const urlsCalled = (fetchImpl: CoreFetch): string[] => fetchImpl.calls.map((call) => call.url.href);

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
    const fetchImpl = coreFetch(200, () => new Response(JSON.stringify({ detail: "rules unavailable" }), { status: 503 }));
    const { backend, area } = backendWith(fetchImpl);

    await backend.examModeStart("example.test");

    expect(await area.get(EXAM_RULES_KEY)).toEqual({ [EXAM_RULES_KEY]: DEFAULT_RULES });
  });

  it("a rules file with no valid rule stores the bundled default rules", async () => {
    const fetchImpl = coreFetch(200, () => coreReply(RULES_ROUTE, { version: 1, rules: [] }));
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

    const body = fetchImpl.calls[0]?.body;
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

  it("proposals after an import confirm read the imported session the confirm returned", async () => {
    const fetchImpl = fakeCoreFetch({
      [IMPORT_CONFIRM_ROUTE]: () => coreReply(IMPORT_CONFIRM_ROUTE, { session_id: 9 }),
      [PROPOSALS_ROUTE]: () => coreReply(PROPOSALS_ROUTE, []),
    });
    const { backend } = backendWith(fetchImpl);

    await expect(backend.examModeImportConfirm(3, [0])).resolves.toEqual({ session_id: 9 });
    await expect(backend.examModeProposals()).resolves.toEqual([]);

    expect(urlsCalled(fetchImpl)).toContain(`${BASE_URL}/exam-mode/sessions/9/proposals`);
  });

  it("proposalsWhy reads the why path of the started session and returns its reason", async () => {
    const fetchImpl = coreFetch();
    const { backend } = backendWith(fetchImpl);
    await backend.examModeStart();

    await expect(backend.examModeProposalsWhy()).resolves.toEqual({ reason: "no_questions" });

    expect(urlsCalled(fetchImpl)).toContain(`${BASE_URL}/exam-mode/sessions/7/proposals/why`);
  });

  it("proposalsWhy without an exam session fails and makes no core call", async () => {
    const fetchImpl = coreFetch();
    const { backend } = backendWith(fetchImpl);

    await expect(backend.examModeProposalsWhy()).rejects.toThrow("no exam session");

    expect(urlsCalled(fetchImpl)).toEqual([]);
  });
});
