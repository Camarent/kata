import { describe, expect, it, vi } from "vitest";
import { CoreAuthError, CoreClient, CoreOfflineError } from "../src/coreClient";
import {
  confirmProposal,
  dismissProposal,
  endSession,
  getRules,
  getSession,
  listProposals,
  postSignal,
  saveResult,
  startSession,
} from "../src/coreClientExamMode";

const BASE = "http://127.0.0.1:8080";

interface Call {
  url: string;
  method: string;
  body: unknown;
}

/** Fake fetch that records calls and answers with `status` and `json` (no body for 204). */
function fakeFetch(status: number, json: unknown = {}) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = init?.body === undefined ? undefined : String(init.body);
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: raw === undefined ? undefined : JSON.parse(raw),
    });
    return new Response(status === 204 ? null : JSON.stringify(json), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
  return { fn: fn as unknown as typeof fetch, calls };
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
    const { fn, calls } = fakeFetch(200, SESSION);
    const got = await startSession(clientWith(fn), "exam.example");
    expect(calls).toEqual([
      { url: `${BASE}/exam-mode/sessions`, method: "POST", body: { site_host: "exam.example" } },
    ]);
    expect(got.id).toBe(7);
    expect(got.idle_timeout_seconds).toBe(900);
  });

  it("startSession without a site host sends an empty body", async () => {
    const { fn, calls } = fakeFetch(200, SESSION);
    await startSession(clientWith(fn));
    expect(calls).toEqual([{ url: `${BASE}/exam-mode/sessions`, method: "POST", body: {} }]);
  });

  it("getSession GETs the session path", async () => {
    const { fn, calls } = fakeFetch(200, SESSION);
    await getSession(clientWith(fn), 7);
    expect(calls).toEqual([{ url: `${BASE}/exam-mode/sessions/7`, method: "GET", body: undefined }]);
  });

  it("getRules GETs the rules route and returns the body as sent", async () => {
    const rulesFile = { version: 1, rules: [] };
    const { fn, calls } = fakeFetch(200, rulesFile);
    const body = await getRules(clientWith(fn));
    expect(calls).toEqual([{ url: `${BASE}/exam-mode/rules`, method: "GET", body: undefined }]);
    expect(body).toEqual(rulesFile);
  });

  it("endSession POSTs to the end path", async () => {
    const { fn, calls } = fakeFetch(200, { ...SESSION, end_reason: "user" });
    const got = await endSession(clientWith(fn), 7);
    expect(calls).toEqual([{ url: `${BASE}/exam-mode/sessions/7/end`, method: "POST", body: undefined }]);
    expect(got.end_reason).toBe("user");
  });

  it("saveResult POSTs the result fields to the result path", async () => {
    const { fn, calls } = fakeFetch(200, SESSION);
    const result = { result_date: "2026-11-28", passed: true, score: "18/20", picked_topic_ids: [2, 5] };
    await saveResult(clientWith(fn), 7, result);
    expect(calls).toEqual([{ url: `${BASE}/exam-mode/sessions/7/result`, method: "POST", body: result }]);
  });
});

describe("postSignal", () => {
  it("POSTs the question to the signals path and returns 202 with its body", async () => {
    const { fn, calls } = fakeFetch(202, { position: 3, status: "pending" });
    const got = await postSignal(clientWith(fn), 7, SIGNAL);
    expect(calls).toEqual([{ url: `${BASE}/exam-mode/sessions/7/signals`, method: "POST", body: SIGNAL }]);
    expect(got).toEqual({ status: 202, body: { position: 3, status: "pending" } });
  });

  it("returns 200 with recorded false when the position is already recorded", async () => {
    const { fn } = fakeFetch(200, { position: 3, recorded: false });
    const got = await postSignal(clientWith(fn), 7, SIGNAL);
    expect(got).toEqual({ status: 200, body: { position: 3, recorded: false } });
  });

  it("returns 409 as a typed result with no body", async () => {
    const { fn } = fakeFetch(409, { detail: "session ended" });
    const got = await postSignal(clientWith(fn), 7, SIGNAL);
    expect(got).toEqual({ status: 409 });
  });

  it("returns 503 as a typed result and does not throw", async () => {
    const { fn } = fakeFetch(503, { detail: "analysis lane full" });
    const got = await postSignal(clientWith(fn), 7, SIGNAL);
    expect(got).toEqual({ status: 503 });
  });

  it("keeps the error body out of the result", async () => {
    const { fn } = fakeFetch(503, { detail: "Q? secret question text" });
    const got = await postSignal(clientWith(fn), 7, SIGNAL);
    expect(JSON.stringify(got)).not.toContain("secret");
  });

  it("still throws on a 401", async () => {
    const { fn } = fakeFetch(401, {});
    await expect(postSignal(clientWith(fn), 7, SIGNAL)).rejects.toBeInstanceOf(CoreAuthError);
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
      { key: "k1", concept_id: 4, topic_id: null, name: "Ohm", decision: { decision: "confirmed", concept_id: 4 } },
      { key: "k2", concept_id: null, topic_id: 2, name: "Watt", decision: null },
    ];
    const { fn, calls } = fakeFetch(200, rows);
    const got = await listProposals(clientWith(fn), 7);
    expect(calls).toEqual([{ url: `${BASE}/exam-mode/sessions/7/proposals`, method: "GET", body: undefined }]);
    expect(got).toEqual(rows);
  });

  it("confirmProposal POSTs key and topic id", async () => {
    const { fn, calls } = fakeFetch(200, { decision: "confirmed", concept_id: 4 });
    const got = await confirmProposal(clientWith(fn), 7, "k1", 9);
    expect(calls).toEqual([
      { url: `${BASE}/exam-mode/sessions/7/proposals/confirm`, method: "POST", body: { key: "k1", topic_id: 9 } },
    ]);
    expect(got).toEqual({ decision: "confirmed", concept_id: 4 });
  });

  it("confirmProposal without a topic id sends only the key", async () => {
    const { fn, calls } = fakeFetch(200, { decision: "confirmed", concept_id: 4 });
    await confirmProposal(clientWith(fn), 7, "k1");
    expect(calls[0].body).toEqual({ key: "k1" });
  });

  it("dismissProposal POSTs the key to the dismiss path", async () => {
    const { fn, calls } = fakeFetch(200, { decision: "dismissed", concept_id: 4 });
    await dismissProposal(clientWith(fn), 7, "k1");
    expect(calls).toEqual([
      { url: `${BASE}/exam-mode/sessions/7/proposals/dismiss`, method: "POST", body: { key: "k1" } },
    ]);
  });
});
