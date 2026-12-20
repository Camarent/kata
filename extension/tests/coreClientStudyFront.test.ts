import { describe, expect, it, vi } from "vitest";
import {
  CoreClient,
  CoreHttpError,
  CoreOfflineError,
  acceptStudyOffer,
  answerStudyDailyItem,
  archiveStudyGoal,
  createStudyGoal,
  dismissStudyOffer,
  getStudyConversation,
  getStudyDaily,
  getStudyTranscriptOffers,
  importStudyGoal,
  listStudyGoals,
  postStudyAssistantTurn,
  postStudyTranscript,
  startStudyAssistant,
} from "../src/coreClient";
import type { Routes } from "../src/generated/coreApi";
import { fakeCoreFetch, type CoreHandlers } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";
const TOKEN = "tok-study-front";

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

/** One study-front method per row: the route it must call, the verb, the path and the call itself. */
interface StudyFrontCase {
  name: string;
  route: keyof Routes;
  method: string;
  path: string;
  call: (client: CoreClient) => Promise<unknown>;
}

const cases: StudyFrontCase[] = [
  {
    name: "createStudyGoal",
    route: "POST /v1/study/goals",
    method: "POST",
    path: "/v1/study/goals",
    call: (c) => createStudyGoal(c, { text: "learn limits", track_id: 2 }),
  },
  {
    name: "listStudyGoals",
    route: "GET /v1/study/goals",
    method: "GET",
    path: "/v1/study/goals",
    call: (c) => listStudyGoals(c, true),
  },
  {
    name: "archiveStudyGoal",
    route: "POST /v1/study/goals/{goal_id}/archive",
    method: "POST",
    path: "/v1/study/goals/6/archive",
    call: (c) => archiveStudyGoal(c, 6),
  },
  {
    name: "importStudyGoal",
    route: "POST /v1/study/goals/{goal_id}/import",
    method: "POST",
    path: "/v1/study/goals/6/import",
    call: (c) => importStudyGoal(c, 6),
  },
  {
    name: "getStudyDaily",
    route: "GET /v1/study/daily",
    method: "GET",
    path: "/v1/study/daily",
    call: (c) => getStudyDaily(c),
  },
  {
    name: "answerStudyDailyItem",
    route: "POST /v1/study/daily/items/{point_id}/answer",
    method: "POST",
    path: "/v1/study/daily/items/8/answer",
    call: (c) => answerStudyDailyItem(c, 8, { answer: "a" }),
  },
  {
    name: "postStudyTranscript",
    route: "POST /v1/study/transcripts",
    method: "POST",
    path: "/v1/study/transcripts",
    call: (c) => postStudyTranscript(c, { text: "lecture notes" }),
  },
  {
    name: "getStudyTranscriptOffers",
    route: "GET /v1/study/transcripts/{job_id}",
    method: "GET",
    path: "/v1/study/transcripts/10",
    call: (c) => getStudyTranscriptOffers(c, 10),
  },
  {
    name: "acceptStudyOffer",
    route: "POST /v1/study/transcripts/offers/{offer_id}/accept",
    method: "POST",
    path: "/v1/study/transcripts/offers/4/accept",
    call: (c) => acceptStudyOffer(c, 4),
  },
  {
    name: "dismissStudyOffer",
    route: "POST /v1/study/transcripts/offers/{offer_id}/dismiss",
    method: "POST",
    path: "/v1/study/transcripts/offers/4/dismiss",
    call: (c) => dismissStudyOffer(c, 4),
  },
  {
    name: "startStudyAssistant",
    route: "POST /v1/study/assistant/conversations",
    method: "POST",
    path: "/v1/study/assistant/conversations",
    call: (c) => startStudyAssistant(c, { mode: "assistant" }),
  },
  {
    name: "postStudyAssistantTurn",
    route: "POST /v1/study/assistant/conversations/{conversation_id}/turns",
    method: "POST",
    path: "/v1/study/assistant/conversations/3/turns",
    call: (c) => postStudyAssistantTurn(c, 3, { text: "why" }),
  },
  {
    name: "getStudyConversation",
    route: "GET /v1/study/assistant/conversations/{conversation_id}",
    method: "GET",
    path: "/v1/study/assistant/conversations/3",
    call: (c) => getStudyConversation(c, 3),
  },
];

describe("study-front client methods: path, verb and bearer header", () => {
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
