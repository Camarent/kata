import { describe, expect, it, vi } from "vitest";
import { CoreAuthError, CoreClient, CoreOfflineError } from "../src/coreClient";
import {
  addDecisionPoint,
  addQuizSource,
  confirmExamResult,
  createGoal,
  createGoalList,
  createTrack,
  deleteTrack,
  dismissExamResult,
  getTrack,
  importExamResult,
  listGoals,
  listGoalsBatch,
  listGoalSources,
  listTracks,
  patchTrack,
  setGoalDeadline,
} from "../src/coreClientTracks";
import { coreReply, fakeCoreFetch, type CoreHandlers } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

/** Fake fetch that fails like a network down (no answer at all). */
function offlineFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch;
}

/** Fake fetch that answers 401 like a signed-out core. */
function unauthorizedFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response(JSON.stringify({ detail: "nope" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
  ) as unknown as typeof fetch;
}

function clientWith(fetchImpl: typeof fetch): CoreClient {
  return new CoreClient({ baseUrl: BASE, auth: { accessToken: async () => "t", refresh: async () => null }, timeoutMs: 1000, fetchImpl });
}

const TRACK = {
  id: 4,
  name: "Algebra",
  deadline: "2027-01-01",
  priority: 2,
  status: "active",
  items: [{ position: 1, label: "Fractions", action: "read", minutes: 20, module_id: null }],
  created_at: "t0",
  updated_at: "t1",
};
const POINT = {
  id: 9,
  track_id: 4,
  after_position: 1,
  due_on: "2027-02-01",
  status: "open",
  choice: null,
  target_track_id: null,
  decided_at: null,
  created_at: "t0",
};
const GOAL = {
  id: 21,
  track_id: 4,
  name: "Fractions",
  deadline: "2027-03-01",
  created_at: "t0",
  known: 2,
  total: 5,
  progress: 0.4,
  velocity_per_day: 0.5,
  pace: "ok",
  projected_finish: "2027-02-10",
};
const SOURCE = {
  id: 31,
  goal_id: 21,
  kind: "text",
  label: "Notes",
  body: "1/2 + 1/3",
  added_at: "t0",
};
const EXAM = {
  id: 6,
  origin: "import",
  taken_at: "2026-11-01T10:00:00Z",
  passed: true,
  score: 0.8,
  status: "pending",
  concepts: [{ concept_id: 3, correct: true, confirmed: false }],
};

/** One call per client function: how it is invoked, the typed handlers that answer it, and the method, path and body it must send. */
interface CallSpec {
  name: string;
  run: (c: CoreClient) => Promise<unknown>;
  handlers: CoreHandlers;
  method: string;
  url: string;
  body: unknown;
  raw?: string;
  reply: unknown;
}

const CALLS: CallSpec[] = [
  {
    name: "listTracks",
    run: (c: CoreClient) => listTracks(c, { limit: 5, beforeId: 12 }),
    handlers: { "GET /v1/tracks": () => ({ items: [TRACK], next_before_id: null }) },
    method: "GET",
    url: `${BASE}/v1/tracks?limit=5&before_id=12`,
    body: undefined,
    reply: { items: [TRACK], next_before_id: null },
  },
  {
    name: "listTracks without options",
    run: (c: CoreClient) => listTracks(c),
    handlers: { "GET /v1/tracks": () => ({ items: [TRACK], next_before_id: null }) },
    method: "GET",
    url: `${BASE}/v1/tracks`,
    body: undefined,
    reply: { items: [TRACK], next_before_id: null },
  },
  {
    name: "createTrack",
    run: (c: CoreClient) => createTrack(c, { name: "Algebra", deadline: "2027-01-01" }),
    handlers: { "POST /v1/tracks": () => coreReply("POST /v1/tracks", TRACK, { status: 201 }) },
    method: "POST",
    url: `${BASE}/v1/tracks`,
    body: { name: "Algebra", deadline: "2027-01-01" },
    reply: TRACK,
  },
  {
    name: "getTrack",
    run: (c: CoreClient) => getTrack(c, 4),
    handlers: { "GET /v1/tracks/{track_id}": () => TRACK },
    method: "GET",
    url: `${BASE}/v1/tracks/4`,
    body: undefined,
    reply: TRACK,
  },
  {
    name: "patchTrack",
    run: (c: CoreClient) => patchTrack(c, 4, { status: "paused" }),
    handlers: { "PATCH /v1/tracks/{track_id}": () => ({ ...TRACK, status: "paused" }) },
    method: "PATCH",
    url: `${BASE}/v1/tracks/4`,
    body: { status: "paused" },
    reply: { ...TRACK, status: "paused" },
  },
  {
    name: "deleteTrack",
    run: (c: CoreClient) => deleteTrack(c, 4),
    handlers: { "DELETE /v1/tracks/{track_id}": () => undefined },
    method: "DELETE",
    url: `${BASE}/v1/tracks/4`,
    body: undefined,
    reply: undefined,
  },
  {
    name: "listGoals",
    run: (c: CoreClient) => listGoals(c, 4),
    handlers: { "GET /v1/tracks/{track_id}/goals": () => [GOAL] },
    method: "GET",
    url: `${BASE}/v1/tracks/4/goals`,
    body: undefined,
    reply: [GOAL],
  },
  {
    name: "createGoal",
    run: (c: CoreClient) => createGoal(c, 4, { name: "Fractions", deadline: "2027-03-01" }),
    handlers: { "POST /v1/tracks/{track_id}/goals": () => coreReply("POST /v1/tracks/{track_id}/goals", GOAL, { status: 201 }) },
    method: "POST",
    url: `${BASE}/v1/tracks/4/goals`,
    body: { name: "Fractions", deadline: "2027-03-01" },
    reply: GOAL,
  },
  {
    name: "setGoalDeadline",
    run: (c: CoreClient) => setGoalDeadline(c, 4, 21, null),
    handlers: {
      "PATCH /v1/tracks/{track_id}/goals/{goal_id}": () => coreReply("PATCH /v1/tracks/{track_id}/goals/{goal_id}", GOAL),
    },
    method: "PATCH",
    url: `${BASE}/v1/tracks/4/goals/21`,
    body: { deadline: null },
    reply: GOAL,
  },
  {
    name: "listGoalSources",
    run: (c: CoreClient) => listGoalSources(c, 4, 21),
    handlers: { "GET /v1/tracks/{track_id}/goals/{goal_id}/sources": () => [SOURCE] },
    method: "GET",
    url: `${BASE}/v1/tracks/4/goals/21/sources`,
    body: undefined,
    reply: [SOURCE],
  },
  {
    name: "createGoalList",
    run: (c: CoreClient) => createGoalList(c, 4, 21, { name: "Missing fractions" }),
    handlers: {
      "POST /v1/tracks/{track_id}/goals/{goal_id}/list": () =>
        coreReply("POST /v1/tracks/{track_id}/goals/{goal_id}/list", { id: 55, name: "Missing fractions", item_count: 3 }, { status: 201 }),
    },
    method: "POST",
    url: `${BASE}/v1/tracks/4/goals/21/list`,
    body: { name: "Missing fractions" },
    reply: { id: 55, name: "Missing fractions", item_count: 3 },
  },
  {
    name: "addDecisionPoint",
    run: (c: CoreClient) => addDecisionPoint(c, 4, { after_position: 1, due_on: "2027-02-01" }),
    handlers: { "POST /v1/tracks/{track_id}/decision-points": () => coreReply("POST /v1/tracks/{track_id}/decision-points", POINT, { status: 201 }) },
    method: "POST",
    url: `${BASE}/v1/tracks/4/decision-points`,
    body: { after_position: 1, due_on: "2027-02-01" },
    reply: POINT,
  },
  {
    name: "addQuizSource",
    run: (c: CoreClient) => addQuizSource(c, "https://example.org/a"),
    handlers: { "POST /quiz/sources": () => coreReply("POST /quiz/sources", { id: 77 }, { status: 202 }) },
    method: "POST",
    url: `${BASE}/quiz/sources`,
    body: { url: "https://example.org/a" },
    reply: { id: 77 },
  },
  {
    name: "importExamResult",
    run: (c: CoreClient) => importExamResult(c, '{"score":0.8}'),
    handlers: { "POST /exams/import": () => EXAM },
    method: "POST",
    url: `${BASE}/exams/import`,
    body: { score: 0.8 },
    raw: '{"score":0.8}',
    reply: EXAM,
  },
  {
    name: "confirmExamResult",
    run: (c: CoreClient) => confirmExamResult(c, 6, [3, 5]),
    handlers: { "POST /exams/{result_id}/confirm": () => EXAM },
    method: "POST",
    url: `${BASE}/exams/6/confirm`,
    body: { concept_ids: [3, 5] },
    reply: EXAM,
  },
  {
    name: "dismissExamResult",
    run: (c: CoreClient) => dismissExamResult(c, 6),
    handlers: { "POST /exams/{result_id}/dismiss": () => ({ ...EXAM, status: "dismissed" }) },
    method: "POST",
    url: `${BASE}/exams/6/dismiss`,
    body: undefined,
    reply: { ...EXAM, status: "dismissed" },
  },
];

describe("coreClientTracks: ok replies", () => {
  for (const call of CALLS) {
    it(`${call.name} sends ${call.method} ${call.url} and returns the reply`, async () => {
      const fn = fakeCoreFetch(call.handlers);
      const result = await call.run(clientWith(fn));
      expect(fn.calls).toHaveLength(1);
      expect(fn.calls[0].method).toBe(call.method);
      expect(fn.calls[0].url.href).toBe(call.url);
      expect(fn.calls[0].body).toEqual(call.body);
      if (call.raw !== undefined) expect(fn.calls[0].raw).toBe(call.raw);
      if (call.name === "addQuizSource") expect(result).toBe(77);
      else if (call.name === "deleteTrack") expect(result).toBeUndefined();
      else expect(result).toEqual(call.reply);
    });
  }

  it("listGoalsBatch sends GET /v1/tracks/goals and keys the goals by numeric track id", async () => {
    const fn = fakeCoreFetch({ "GET /v1/tracks/goals": () => ({ goals: { "4": [GOAL], "9": [] } }) });
    const result = await listGoalsBatch(clientWith(fn), [4, 9]);
    expect(fn.calls).toHaveLength(1);
    expect(fn.calls[0].method).toBe("GET");
    expect(fn.calls[0].url.href).toBe(`${BASE}/v1/tracks/goals?track_ids=4%2C9`);
    expect(result).toEqual({ 4: [GOAL], 9: [] });
  });
});

describe("coreClientTracks: fields the schema types wider than the add-on", () => {
  it("listGoals throws on a pace outside the four values", async () => {
    const fn = fakeCoreFetch({ "GET /v1/tracks/{track_id}/goals": () => [{ ...GOAL, pace: "warp" }] });
    await expect(listGoals(clientWith(fn), 4)).rejects.toThrow("unknown goal pace: warp");
  });

  it("patchTrack throws on a status outside active/paused/dropped", async () => {
    const fn = fakeCoreFetch({ "PATCH /v1/tracks/{track_id}": () => TRACK });
    await expect(patchTrack(clientWith(fn), 4, { status: "weird" })).rejects.toThrow("unknown track status: weird");
  });
});

describe("coreClientTracks: auth and offline", () => {
  for (const call of CALLS) {
    it(`${call.name} throws CoreAuthError on 401`, async () => {
      await expect(call.run(clientWith(unauthorizedFetch()))).rejects.toBeInstanceOf(CoreAuthError);
    });

    it(`${call.name} throws CoreOfflineError when the network fails`, async () => {
      await expect(call.run(clientWith(offlineFetch()))).rejects.toBeInstanceOf(CoreOfflineError);
    });
  }
});
