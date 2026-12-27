import { describe, expect, it, vi } from "vitest";
import { CoreAuthError, CoreClient, CoreOfflineError } from "../src/coreClient";
import {
  confirmImport,
  confirmProposal,
  dismissProposal,
  endSession,
  getImport,
  getRules,
  getSession,
  listProposals,
  postImport,
  postSignal,
  proposalsWhy,
  saveResult,
  startSession,
} from "../src/coreClientExamMode";
import { coreReply, fakeCoreFetch, type CoreCall } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

/** The request as the test compares it: full URL, method and parsed body. */
function seen(calls: CoreCall[]): { url: string; method: string; body: unknown }[] {
  return calls.map((call) => ({ url: call.url.href, method: call.method, body: call.body }));
}

function clientWith(fetchImpl: typeof fetch): CoreClient {
  return new CoreClient({ baseUrl: BASE, auth: { accessToken: async () => "t", refresh: async () => null }, timeoutMs: 1000, fetchImpl });
}

const SESSION = {
  id: 7,
  site_host: "exam.example",
  started_at: "2026-11-28T10:00:00Z",
  last_activity_at: "2026-11-28T10:05:00Z",
  ended_at: null,
  end_reason: null,
  result_date: null,
  passed: null,
  score: null,
  picked_topic_ids: [],
  idle_timeout_seconds: 900,
};

const SIGNAL = { position: 3, question: "Q?", choices: ["a", "b"], picked: 1 };

describe("exam mode session calls", () => {
  it("startSession POSTs the site host", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /exam-mode/sessions": () => coreReply("POST /exam-mode/sessions", SESSION),
    });
    const got = await startSession(clientWith(fetchImpl), "exam.example");
    expect(seen(fetchImpl.calls)).toEqual([
      { url: `${BASE}/exam-mode/sessions`, method: "POST", body: { site_host: "exam.example" } },
    ]);
    expect(got.id).toBe(7);
    expect(got.idle_timeout_seconds).toBe(900);
  });

  it("startSession without a site host sends an empty body", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /exam-mode/sessions": () => coreReply("POST /exam-mode/sessions", SESSION),
    });
    await startSession(clientWith(fetchImpl));
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/sessions`, method: "POST", body: {} }]);
  });

  it("getSession GETs the session path", async () => {
    const fetchImpl = fakeCoreFetch({
      "GET /exam-mode/sessions/{session_id}": () => coreReply("GET /exam-mode/sessions/{session_id}", SESSION),
    });
    await getSession(clientWith(fetchImpl), 7);
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/sessions/7`, method: "GET", body: undefined }]);
  });

  it("getRules GETs the rules route and returns the body as sent", async () => {
    const rulesFile = { version: 1, rules: [] };
    const fetchImpl = fakeCoreFetch({
      "GET /exam-mode/rules": () => coreReply("GET /exam-mode/rules", rulesFile),
    });
    const body = await getRules(clientWith(fetchImpl));
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/rules`, method: "GET", body: undefined }]);
    expect(body).toEqual(rulesFile);
  });

  it("endSession POSTs to the end path", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /exam-mode/sessions/{session_id}/end": () =>
        coreReply("POST /exam-mode/sessions/{session_id}/end", { ...SESSION, end_reason: "user" }),
    });
    const got = await endSession(clientWith(fetchImpl), 7);
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/sessions/7/end`, method: "POST", body: undefined }]);
    expect(got.end_reason).toBe("user");
  });

  it("saveResult POSTs the result fields to the result path", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /exam-mode/sessions/{session_id}/result": () =>
        coreReply("POST /exam-mode/sessions/{session_id}/result", SESSION),
    });
    const result = { result_date: "2026-11-28", passed: true, score: "18/20", picked_topic_ids: [2, 5] };
    await saveResult(clientWith(fetchImpl), 7, result);
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/sessions/7/result`, method: "POST", body: result }]);
  });
});

describe("postSignal", () => {
  const SIGNAL_ROUTE = "POST /exam-mode/sessions/{session_id}/signals";

  it("POSTs the question to the signals path and returns 202 with its body", async () => {
    const fetchImpl = fakeCoreFetch({
      [SIGNAL_ROUTE]: () => coreReply(SIGNAL_ROUTE, { position: 3, status: "pending" }, { status: 202 }),
    });
    const got = await postSignal(clientWith(fetchImpl), 7, SIGNAL);
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/sessions/7/signals`, method: "POST", body: SIGNAL }]);
    expect(got).toEqual({ status: 202, body: { position: 3, status: "pending" } });
  });

  it("returns 200 with recorded false when the position is already recorded", async () => {
    const fetchImpl = fakeCoreFetch({
      [SIGNAL_ROUTE]: () => coreReply(SIGNAL_ROUTE, { position: 3, recorded: false }),
    });
    const got = await postSignal(clientWith(fetchImpl), 7, SIGNAL);
    expect(got).toEqual({ status: 200, body: { position: 3, recorded: false } });
  });

  it("returns 409 as a typed result with no body", async () => {
    const fetchImpl = fakeCoreFetch({
      [SIGNAL_ROUTE]: () => new Response(JSON.stringify({ detail: "session ended" }), { status: 409 }),
    });
    const got = await postSignal(clientWith(fetchImpl), 7, SIGNAL);
    expect(got).toEqual({ status: 409 });
  });

  it("returns 503 as a typed result and does not throw", async () => {
    const fetchImpl = fakeCoreFetch({
      [SIGNAL_ROUTE]: () => new Response(JSON.stringify({ detail: "analysis lane full" }), { status: 503 }),
    });
    const got = await postSignal(clientWith(fetchImpl), 7, SIGNAL);
    expect(got).toEqual({ status: 503 });
  });

  it("keeps the error body out of the result", async () => {
    const fetchImpl = fakeCoreFetch({
      [SIGNAL_ROUTE]: () => new Response(JSON.stringify({ detail: "Q? secret question text" }), { status: 503 }),
    });
    const got = await postSignal(clientWith(fetchImpl), 7, SIGNAL);
    expect(JSON.stringify(got)).not.toContain("secret");
  });

  it("still throws on a 401", async () => {
    const fetchImpl = fakeCoreFetch({
      [SIGNAL_ROUTE]: () => new Response(JSON.stringify({}), { status: 401 }),
    });
    await expect(postSignal(clientWith(fetchImpl), 7, SIGNAL)).rejects.toBeInstanceOf(CoreAuthError);
  });

  it("still throws when the core is offline", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(postSignal(clientWith(fetchImpl), 7, SIGNAL)).rejects.toBeInstanceOf(CoreOfflineError);
  });
});

describe("proposal calls", () => {
  it("listProposals GETs the proposals path", async () => {
    const rows = [
      { key: "k1", concept_id: 4, topic_id: null, name: "Ohm", target: "known", decision: { decision: "confirmed", concept_id: 4 } },
      { key: "k2", concept_id: null, topic_id: 2, name: "Watt", target: "learning", decision: null },
    ];
    const fetchImpl = fakeCoreFetch({
      "GET /exam-mode/sessions/{session_id}/proposals": () =>
        coreReply("GET /exam-mode/sessions/{session_id}/proposals", rows),
    });
    const got = await listProposals(clientWith(fetchImpl), 7);
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/sessions/7/proposals`, method: "GET", body: undefined }]);
    expect(got).toEqual(rows);
  });

  it("proposalsWhy GETs the why path of the session", async () => {
    const fetchImpl = fakeCoreFetch({
      "GET /exam-mode/sessions/{session_id}/proposals/why": () =>
        coreReply("GET /exam-mode/sessions/{session_id}/proposals/why", { reason: "no_questions" }),
    });
    const got = await proposalsWhy(clientWith(fetchImpl), 7);
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/sessions/7/proposals/why`, method: "GET", body: undefined }]);
    expect(got).toEqual({ reason: "no_questions" });
  });

  it("confirmProposal POSTs key and topic id", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /exam-mode/sessions/{session_id}/proposals/confirm": () =>
        coreReply("POST /exam-mode/sessions/{session_id}/proposals/confirm", { decision: "confirmed", concept_id: 4 }),
    });
    const got = await confirmProposal(clientWith(fetchImpl), 7, "k1", 9);
    expect(seen(fetchImpl.calls)).toEqual([
      { url: `${BASE}/exam-mode/sessions/7/proposals/confirm`, method: "POST", body: { key: "k1", topic_id: 9 } },
    ]);
    expect(got).toEqual({ decision: "confirmed", concept_id: 4 });
  });

  it("confirmProposal without a topic id sends only the key", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /exam-mode/sessions/{session_id}/proposals/confirm": () =>
        coreReply("POST /exam-mode/sessions/{session_id}/proposals/confirm", { decision: "confirmed", concept_id: 4 }),
    });
    await confirmProposal(clientWith(fetchImpl), 7, "k1");
    expect(fetchImpl.calls[0]?.body).toEqual({ key: "k1" });
  });

  it("dismissProposal POSTs the key to the dismiss path", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /exam-mode/sessions/{session_id}/proposals/dismiss": () =>
        coreReply("POST /exam-mode/sessions/{session_id}/proposals/dismiss", { decision: "dismissed", concept_id: 4 }),
    });
    await dismissProposal(clientWith(fetchImpl), 7, "k1");
    expect(seen(fetchImpl.calls)).toEqual([
      { url: `${BASE}/exam-mode/sessions/7/proposals/dismiss`, method: "POST", body: { key: "k1" } },
    ]);
  });
});

describe("import calls", () => {
  const TICKET_ROUTE = "GET /exam-mode/import/{ticket}";

  it("postImport sends the file text as the raw body and returns the 202 ticket", async () => {
    const text = JSON.stringify("Q1? a) b) c)");
    const fetchImpl = fakeCoreFetch({
      "POST /exam-mode/import": () => coreReply("POST /exam-mode/import", { ticket: 5, status: "pending" }, { status: 202 }),
    });
    const got = await postImport(clientWith(fetchImpl), text);
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/import`, method: "POST", body: "Q1? a) b) c)" }]);
    expect(got).toEqual({ ticket: 5, status: "pending" });
  });

  it("getImport returns 202 pending with no preview while the core parses", async () => {
    const fetchImpl = fakeCoreFetch({
      [TICKET_ROUTE]: () => coreReply(TICKET_ROUTE, { ticket: 5, status: "pending" }, { status: 202 }),
    });
    const got = await getImport(clientWith(fetchImpl), 5);
    expect(seen(fetchImpl.calls)).toEqual([{ url: `${BASE}/exam-mode/import/5`, method: "GET", body: undefined }]);
    expect(got).toEqual({ status: 202, body: { ticket: 5, status: "pending" } });
  });

  it("getImport returns 200 with the preview shape the caller reads (title and questions)", async () => {
    const preview = {
      title: "Midterm",
      questions: [
        { position: 1, question: "Q?", choices: ["a", "b"], answer: "a", correct: true, concept_ids: [4], proposed_names: [] },
      ],
    };
    const fetchImpl = fakeCoreFetch({
      [TICKET_ROUTE]: () => coreReply(TICKET_ROUTE, { ticket: 5, status: "ready", preview }),
    });
    const got = await getImport(clientWith(fetchImpl), 5);
    expect(got.status).toBe(200);
    expect(got.body?.preview?.title).toBe("Midterm");
    expect(got.body?.preview?.questions).toEqual(preview.questions);
  });

  it("getImport returns 404 as a typed result with no body", async () => {
    const fetchImpl = fakeCoreFetch({
      [TICKET_ROUTE]: () => new Response(JSON.stringify({ detail: "no such ticket" }), { status: 404 }),
    });
    const got = await getImport(clientWith(fetchImpl), 5);
    expect(got).toEqual({ status: 404 });
  });

  it("confirmImport POSTs the kept positions and returns the session id", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /exam-mode/import/{ticket}/confirm": () =>
        coreReply("POST /exam-mode/import/{ticket}/confirm", { session_id: 7 }),
    });
    const got = await confirmImport(clientWith(fetchImpl), 5, [1, 3]);
    expect(seen(fetchImpl.calls)).toEqual([
      { url: `${BASE}/exam-mode/import/5/confirm`, method: "POST", body: { positions: [1, 3] } },
    ]);
    expect(got).toEqual({ session_id: 7 });
  });
});
