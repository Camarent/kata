import { describe, expect, it, vi } from "vitest";
import { createBackend } from "../src/backgroundBackend";
import { assistantApi } from "../src/cardRequests";
import { handlePanelMessage } from "../src/backgroundPanel";
import { ExamModeFlag, type StorageChangeSource } from "../src/examMode";
import { gateBackend } from "../src/examModeGate";
import type { ChromeLike } from "../src/messages";
import type { StorageArea } from "../src/tokenStore";

const BASE_URL = "http://127.0.0.1:8080";
const SESSION_KEY = "kata.session";
const FLAG_KEY = "kata.examMode";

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

function noChanges(): StorageChangeSource {
  return { addListener() {} };
}

function signedInArea(extra: Record<string, unknown> = {}): StorageArea {
  return memoryArea({
    [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
    ...extra,
  });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Fake core: every request is counted and answered with the same JSON body. */
function answeringFetch(body: unknown) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    json(body),
  );
}

/** The one request the fake core saw: its URL and method. */
function sentTo(fetchImpl: ReturnType<typeof answeringFetch>): {
  url: URL;
  method: string;
  body: unknown;
} {
  const call = fetchImpl.mock.calls[0];
  if (call === undefined) throw new Error("the fake core got no request");
  const [input, init] = call;
  const url = new URL(
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url,
  );
  const body =
    init?.body === undefined ? undefined : JSON.parse(String(init.body));
  return { url, method: (init?.method ?? "GET").toUpperCase(), body };
}

function backendOver(fetchImpl: ReturnType<typeof answeringFetch>) {
  const api = {} as unknown as ChromeLike;
  return createBackend(
    api,
    signedInArea(),
    fetchImpl as unknown as typeof fetch,
  );
}

describe("study quiz panel messages", () => {
  it("panel:studyQuiz reads the quiz by id through the quiz route", async () => {
    const quiz = { id: 3, items: [] };
    const fetchImpl = answeringFetch(quiz);
    const reply = await handlePanelMessage(backendOver(fetchImpl), {
      type: "panel:studyQuiz",
      quizId: 3,
    });
    expect(reply).toEqual({ ok: true, data: quiz });
    expect(sentTo(fetchImpl).url.pathname).toBe("/v1/study/quizzes/3");
    expect(sentTo(fetchImpl).method).toBe("GET");
  });

  it("panel:studyGrade reads the grade of the ask through the grade route", async () => {
    const grade = {
      status: "graded",
      verdict: "right",
      quote: "q",
      ask_id: 9,
      attempt_id: 1,
    };
    const fetchImpl = answeringFetch(grade);
    const reply = await handlePanelMessage(backendOver(fetchImpl), {
      type: "panel:studyGrade",
      jobId: 9,
    });
    expect(reply).toEqual({ ok: true, data: grade });
    expect(sentTo(fetchImpl).url.pathname).toBe("/v1/study/asks/9/grade");
    expect(sentTo(fetchImpl).method).toBe("GET");
  });

  it("panel:studyAsk reads the status of the ask through the ask route", async () => {
    const ask = { status: "pending", job_id: 12 };
    const fetchImpl = answeringFetch(ask);
    const reply = await handlePanelMessage(backendOver(fetchImpl), {
      type: "panel:studyAsk",
      jobId: 12,
    });
    expect(reply).toEqual({ ok: true, data: ask });
    expect(sentTo(fetchImpl).url.pathname).toBe("/v1/study/asks/12");
    expect(sentTo(fetchImpl).method).toBe("GET");
  });
});

describe("card assistant getStudyAsk", () => {
  it("sends panel:studyAsk with the job id and returns the ask status", async () => {
    const ask = { status: "answered", job_id: 12 };
    const sent: unknown[] = [];
    const api = assistantApi({
      sendMessage: async (message) => {
        sent.push(message);
        return { ok: true, data: ask };
      },
    });
    const status = await api.getStudyAsk?.(12);
    expect(sent).toEqual([{ type: "panel:studyAsk", jobId: 12 }]);
    expect(status).toEqual(ask);
  });
});

describe("mini quiz scope", () => {
  const questions = [
    {
      id: 4,
      question: "What is SYN?",
      choices: ["SYN", "ACK"],
      licence: "CC0",
      source_url: "https://example.org/q",
      tier: 1,
    },
  ];

  it("a page scope is sent as page_url and nothing else", async () => {
    const fetchImpl = answeringFetch(questions);
    await handlePanelMessage(backendOver(fetchImpl), {
      type: "panel:miniQuiz",
      scope: { kind: "page", pageUrl: "https://example.org/lesson" },
    });
    const { url } = sentTo(fetchImpl);
    expect(url.pathname).toBe("/quiz/mini");
    expect(url.searchParams.get("page_url")).toBe("https://example.org/lesson");
    expect(url.searchParams.has("track_id")).toBe(false);
  });

  it("a track scope is sent as track_id and nothing else", async () => {
    const fetchImpl = answeringFetch(questions);
    await handlePanelMessage(backendOver(fetchImpl), {
      type: "panel:miniQuiz",
      scope: { kind: "track", trackId: 7 },
    });
    const { url } = sentTo(fetchImpl);
    expect(url.searchParams.get("track_id")).toBe("7");
    expect(url.searchParams.has("page_url")).toBe(false);
  });

  it("no scope sends neither page_url nor track_id", async () => {
    const fetchImpl = answeringFetch(questions);
    const reply = await handlePanelMessage(backendOver(fetchImpl), {
      type: "panel:miniQuiz",
    });
    expect(reply).toEqual({ ok: true, data: questions });
    expect(sentTo(fetchImpl).url.search).toBe("");
  });
});

describe("mini quiz answer", () => {
  it("panel:miniQuizAnswer posts the question id and choice and replies with the answer", async () => {
    const answer = {
      correct: true,
      state: "known",
      right_index: 0,
      quote: "q",
      concept: null,
    };
    const fetchImpl = answeringFetch(answer);
    const reply = await handlePanelMessage(backendOver(fetchImpl), {
      type: "panel:miniQuizAnswer",
      questionId: 4,
      choice: 0,
    });
    expect(reply).toEqual({ ok: true, data: answer });
    expect(sentTo(fetchImpl).url.pathname).toBe("/quiz/answer");
    expect(sentTo(fetchImpl).method).toBe("POST");
    expect(sentTo(fetchImpl).body).toEqual({ question_id: 4, choice: 0 });
  });
});

describe("study quiz plumbing in exam mode", () => {
  /** A backend behind the gate with exam mode on; the fake core is counted. */
  async function gatedWhileExamOn() {
    const flagValue = {
      [FLAG_KEY]: {
        sessionId: "7",
        startedAt: Date.now(),
        lastActivityAt: Date.now(),
        idleTimeoutSeconds: 60,
      },
    };
    const area = signedInArea(flagValue);
    const flag = new ExamModeFlag(area, noChanges());
    await flag.load();
    const fetchImpl = answeringFetch([]);
    const backend = gateBackend(backendOver(fetchImpl), flag);
    return { backend, fetchImpl };
  }

  it("the mini quiz stays empty and sends nothing to the core", async () => {
    const { backend, fetchImpl } = await gatedWhileExamOn();
    const reply = await handlePanelMessage(backend, {
      type: "panel:miniQuiz",
      scope: { kind: "page", pageUrl: "https://example.org/lesson" },
    });
    expect(reply).toEqual({ ok: true, data: [] });
    expect(fetchImpl).toHaveBeenCalledTimes(0);
  });

  it("an answer is refused with the exam mode code and sends nothing to the core", async () => {
    const { backend, fetchImpl } = await gatedWhileExamOn();
    const reply = await handlePanelMessage(backend, {
      type: "panel:miniQuizAnswer",
      questionId: 4,
      choice: 0,
    });
    expect(reply).toEqual({
      ok: false,
      error: "core answered HTTP 403",
      status: 403,
      code: "exam_mode",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(0);
  });
});
