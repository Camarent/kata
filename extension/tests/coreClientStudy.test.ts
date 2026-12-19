import { describe, expect, it, vi } from "vitest";
import {
  CoreClient,
  CoreHttpError,
  CoreOfflineError,
  acceptStudyReport,
  answerStudyCalibration,
  answerStudyQuizItem,
  createStudyQuiz,
  createStudyReport,
  getStudyExplainBack,
  getStudyProfile,
  getStudyQuiz,
  listStudyAttempts,
  listStudyKnown,
  listStudyReports,
  nextStudyCalibration,
  pollStudyAsk,
  postStudyAttempt,
  postStudyExplainBack,
  putStudyProfile,
  rejectStudyReport,
  startStudyCalibration,
} from "../src/coreClient";
import type { Routes } from "../src/generated/coreApi";
import { fakeCoreFetch, type CoreHandlers } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";
const TOKEN = "tok-study";

function fakeAuth(token: string) {
  return {
    accessToken: vi.fn(async () => token),
    refresh: vi.fn(async () => token),
  };
}

function jsonReply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function clientWith(handlers: CoreHandlers) {
  const fetchImpl = fakeCoreFetch(handlers);
  const client = new CoreClient({
    baseUrl: BASE,
    auth: fakeAuth(TOKEN),
    timeoutMs: 1000,
    fetchImpl,
  });
  return { client, fetchImpl };
}

/** One study method per row: the route it must call, the verb, the path and a handler answer. */
interface StudyCase {
  name: string;
  route: keyof Routes;
  method: string;
  path: string;
  call: (client: CoreClient) => Promise<unknown>;
}

const cases: StudyCase[] = [
  {
    name: "postStudyAttempt",
    route: "POST /v1/study/attempts",
    method: "POST",
    path: "/v1/study/attempts",
    call: (c) =>
      postStudyAttempt(c, {
        mode: "quiz",
        grader: "exact",
        qtype: "recall",
        concept_id: 3,
        answer: "x",
        verdict: "correct",
      }),
  },
  {
    name: "listStudyAttempts",
    route: "GET /v1/study/attempts",
    method: "GET",
    path: "/v1/study/attempts",
    call: (c) => listStudyAttempts(c, 5),
  },
  {
    name: "getStudyProfile",
    route: "GET /v1/study/profile",
    method: "GET",
    path: "/v1/study/profile",
    call: (c) => getStudyProfile(c),
  },
  {
    name: "putStudyProfile",
    route: "PUT /v1/study/profile",
    method: "PUT",
    path: "/v1/study/profile",
    call: (c) =>
      putStudyProfile(c, {
        daily_cap: 10,
        daily_minutes: 20,
        interval_bias: 1,
        seconds_per_item: 30,
        target_retention: 0.9,
      }),
  },
  {
    name: "listStudyKnown",
    route: "GET /v1/study/known",
    method: "GET",
    path: "/v1/study/known",
    call: (c) => listStudyKnown(c),
  },
  {
    name: "pollStudyAsk",
    route: "GET /v1/study/asks/{job_id}",
    method: "GET",
    path: "/v1/study/asks/7",
    call: (c) => pollStudyAsk(c, 7),
  },
  {
    name: "createStudyReport",
    route: "POST /v1/study/reports",
    method: "POST",
    path: "/v1/study/reports",
    call: (c) =>
      createStudyReport(c, { entity: "concept", entity_id: 4, note: "wrong" }),
  },
  {
    name: "listStudyReports",
    route: "GET /v1/study/reports",
    method: "GET",
    path: "/v1/study/reports",
    call: (c) => listStudyReports(c),
  },
  {
    name: "acceptStudyReport",
    route: "POST /v1/study/reports/{report_id}/accept",
    method: "POST",
    path: "/v1/study/reports/9/accept",
    call: (c) => acceptStudyReport(c, 9),
  },
  {
    name: "rejectStudyReport",
    route: "POST /v1/study/reports/{report_id}/reject",
    method: "POST",
    path: "/v1/study/reports/9/reject",
    call: (c) => rejectStudyReport(c, 9),
  },
  {
    name: "createStudyQuiz",
    route: "POST /v1/study/quizzes",
    method: "POST",
    path: "/v1/study/quizzes",
    call: (c) => createStudyQuiz(c),
  },
  {
    name: "getStudyQuiz",
    route: "GET /v1/study/quizzes/{quiz_id}",
    method: "GET",
    path: "/v1/study/quizzes/5",
    call: (c) => getStudyQuiz(c, 5),
  },
  {
    name: "answerStudyQuizItem",
    route: "POST /v1/study/quizzes/{quiz_id}/items/{pos}/answer",
    method: "POST",
    path: "/v1/study/quizzes/5/items/2/answer",
    call: (c) => answerStudyQuizItem(c, 5, 2, { answer: "a" }),
  },
  {
    name: "postStudyExplainBack",
    route: "POST /study/explain-back",
    method: "POST",
    path: "/study/explain-back",
    call: (c) =>
      postStudyExplainBack(c, { concept_id: 3, explanation: "because" }),
  },
  {
    name: "getStudyExplainBack",
    route: "GET /study/explain-back/{job_id}",
    method: "GET",
    path: "/study/explain-back/11",
    call: (c) => getStudyExplainBack(c, 11),
  },
  {
    name: "startStudyCalibration",
    route: "POST /study/calibration",
    method: "POST",
    path: "/study/calibration",
    call: (c) => startStudyCalibration(c, { concept_id: 3 }),
  },
  {
    name: "answerStudyCalibration",
    route: "POST /study/calibration/{run_id}/answer",
    method: "POST",
    path: "/study/calibration/12/answer",
    call: (c) => answerStudyCalibration(c, 12, { correct: true }),
  },
  {
    name: "nextStudyCalibration",
    route: "POST /study/calibration/{run_id}/next",
    method: "POST",
    path: "/study/calibration/12/next",
    call: (c) => nextStudyCalibration(c, 12),
  },
];

describe("study client methods: path, verb and bearer header", () => {
  for (const tc of cases) {
    it(`${tc.name} calls ${tc.method} ${tc.path} with the bearer token`, async () => {
      const handlers: CoreHandlers = {
        [tc.route]: () => jsonReply({}, 200),
      };
      const { client, fetchImpl } = clientWith(handlers);
      await tc.call(client);
      expect(fetchImpl.calls).toHaveLength(1);
      expect(fetchImpl.calls[0].method).toBe(tc.method);
      expect(fetchImpl.calls[0].url.pathname).toBe(tc.path);
      expect(fetchImpl.calls[0].headers.get("Authorization")).toBe(
        `Bearer ${TOKEN}`,
      );
    });

    it(`${tc.name} rejects with CoreHttpError on a 404`, async () => {
      const handlers: CoreHandlers = {
        [tc.route]: () => new Response(null, { status: 404 }),
      };
      const { client } = clientWith(handlers);
      await expect(tc.call(client)).rejects.toBeInstanceOf(CoreHttpError);
    });

    it(`${tc.name} rejects with CoreOfflineError when the network fails`, async () => {
      const fetchImpl = vi.fn(async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch;
      const client = new CoreClient({
        baseUrl: BASE,
        auth: fakeAuth(TOKEN),
        timeoutMs: 1000,
        fetchImpl,
      });
      await expect(tc.call(client)).rejects.toBeInstanceOf(CoreOfflineError);
    });
  }
});
