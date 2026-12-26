import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MINI_QUIZ_TIMEOUT_MS, mountCardHost } from "../src/cardHost";
import {
  QUIZ_EMPTY_TEXT,
  QUIZ_MARK_REFUSED_TEXT,
  QUIZ_MARKED_TEXT,
  QUIZ_RETRY_LABEL,
} from "../src/ui/quizStrings";
import { QUIZ_RUN_TEXT } from "../src/ui/strings";
import { studyMessage } from "../src/ui/userMessage";
import { queryAllDeep, queryDeep } from "./helpers/shadow";

const questions = [
  {
    id: 1,
    question: "What is a kata?",
    choices: ["a practised form", "a bird"],
    source_url: "https://example.test/kata",
    tier: 1,
    licence: "CC-BY",
  },
];

const twoQuestions = [
  ...questions,
  {
    id: 2,
    question: "What is a quiz?",
    choices: ["a test", "a song"],
    source_url: "https://example.test/quiz",
    tier: 1,
    licence: "CC-BY",
  },
];

/** Lets the awaited mini quiz reply run; fake timers do not stop promise jobs. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};
const press = (selector: string): void =>
  (queryDeep(document, selector) as HTMLButtonElement | null)?.click();
const quizText = (): string =>
  queryDeep(document, ".card-quiz")?.textContent ?? "";

describe("card quiz retry", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.getElementById("kata-card-host")?.remove();
    document.getElementById("kata-overlay-host")?.remove();
  });

  it("an empty mini quiz reply shows the no-questions message and a Retry button", async () => {
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: [] }));
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    try {
      cards.open();
      press(".quiz");
      await flush();
      expect(quizText()).toContain(QUIZ_EMPTY_TEXT);
      expect(quizText()).toContain("No quiz question comes from this page");
      expect(quizText()).toContain("quiz source");
      expect(queryDeep(document, ".card-quiz .quiz-run")).toBeNull();
      expect(queryDeep(document, ".card-quiz .quiz-choice")).toBeNull();
      expect(queryDeep(document, ".card-quiz .retry")?.textContent).toBe(
        QUIZ_RETRY_LABEL,
      );
    } finally {
      cards.dispose();
    }
  });

  it("the quiz card's cross closes the card and runs the collapse the main card cross runs", async () => {
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: questions }));
    const onCollapse = vi.fn();
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, { onCollapse });
    try {
      cards.open();
      press(".quiz");
      await flush();
      expect(queryDeep(document, ".card-quiz")).not.toBeNull();
      press(".card-quiz .x");
      expect(queryDeep(document, ".card-quiz")).toBeNull();
      expect(onCollapse).toHaveBeenCalledTimes(1);
    } finally {
      cards.dispose();
    }
  });

  it("a refused mini quiz reply shows the error line and a Retry button", async () => {
    const sendMessage = vi.fn(() =>
      Promise.resolve({ ok: false, error: "refused" }),
    );
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    try {
      cards.open();
      press(".quiz");
      await flush();
      expect(queryDeep(document, ".card-quiz .quiz-status")?.textContent).toBe(
        QUIZ_RUN_TEXT.error,
      );
      expect(queryDeep(document, ".card-quiz .retry")).not.toBeNull();
    } finally {
      cards.dispose();
    }
  });

  it("a reply that does not arrive in time shows the error line and Retry; a late reply changes nothing", async () => {
    let answer: (reply: unknown) => void = () => undefined;
    const sendMessage = vi.fn(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    try {
      cards.open();
      press(".quiz");
      await flush();
      vi.advanceTimersByTime(MINI_QUIZ_TIMEOUT_MS);
      expect(queryDeep(document, ".card-quiz .quiz-status")?.textContent).toBe(
        QUIZ_RUN_TEXT.error,
      );
      expect(queryDeep(document, ".card-quiz .retry")).not.toBeNull();
      answer({ ok: true, data: questions });
      await flush();
      expect(quizText()).not.toContain("What is a kata?");
      expect(queryDeep(document, ".card-quiz .quiz-status")?.textContent).toBe(
        QUIZ_RUN_TEXT.error,
      );
    } finally {
      cards.dispose();
    }
  });

  it("Retry asks again and shows the questions when they arrive", async () => {
    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: "refused" })
      .mockResolvedValueOnce({ ok: true, data: questions });
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    try {
      cards.open();
      press(".quiz");
      await flush();
      press(".card-quiz .retry");
      await flush();
      expect(sendMessage).toHaveBeenCalledTimes(2);
      expect(quizText()).toContain("What is a kata?");
      expect(queryDeep(document, ".card-quiz .retry")).toBeNull();
    } finally {
      cards.dispose();
    }
  });

  it("the mini quiz asks for the page address of the card", async () => {
    const sendMessage = vi.fn(() => Promise.resolve({ ok: true, data: [] }));
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    try {
      cards.open();
      press(".quiz");
      await flush();
      expect(sendMessage).toHaveBeenCalledWith({
        type: "panel:miniQuiz",
        scope: { kind: "page", pageUrl: document.location.href },
      });
    } finally {
      cards.dispose();
    }
  });

  it("the questions show as a run: one choice button per choice, and the answer is sent for the pick", async () => {
    const sendMessage = vi.fn((message: { type: string }) =>
      Promise.resolve(
        message.type === "panel:miniQuizAnswer"
          ? { ok: true, data: { correct: true, quote: "a form", right_index: 0, state: "learning" } }
          : { ok: true, data: questions },
      ),
    );
    const cards = mountCardHost(
      document,
      { sendMessage: sendMessage as never },
      {},
    );
    try {
      cards.open();
      press(".quiz");
      await flush();
      expect(queryDeep(document, ".card-quiz .quiz-choice button")).not.toBeNull();
      press(".card-quiz .quiz-choice button");
      await flush();
      expect(sendMessage).toHaveBeenLastCalledWith({
        type: "panel:miniQuizAnswer",
        questionId: 1,
        choice: 0,
      });
      expect(quizText()).toContain("Right.");
    } finally {
      cards.dispose();
    }
  });

  const answerReply = {
    ok: true,
    data: { correct: true, quote: "a form", right_index: 0, state: "learning", concept: { id: 7, label: "Kata" } },
  };

  it("Mark as Known pressed twice sends one panel:setConcept with known", async () => {
    const sendMessage = vi.fn((message: { type: string }) => {
      if (message.type === "panel:miniQuizAnswer") return Promise.resolve(answerReply);
      if (message.type === "panel:setConcept") return Promise.resolve({ ok: true });
      return Promise.resolve({ ok: true, data: questions });
    });
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    try {
      cards.open();
      press(".quiz");
      await flush();
      press(".card-quiz .quiz-choice button");
      await flush();
      press(".card-quiz .next");
      await flush();
      const mark = queryDeep(document, ".card-quiz .quiz-concept button") as HTMLButtonElement;
      mark.click();
      // A disabled button swallows a click; enable it so the second press reaches the card.
      mark.disabled = false;
      mark.click();
      await flush();
      const marks = sendMessage.mock.calls.filter(([message]) => message.type === "panel:setConcept");
      expect(marks).toEqual([[{ type: "panel:setConcept", conceptId: 7, state: "known" }]]);
    } finally {
      cards.dispose();
    }
  });

  it("a refused Mark as Known send says so and keeps the button", async () => {
    const sendMessage = vi.fn((message: { type: string }) => {
      if (message.type === "panel:miniQuizAnswer") return Promise.resolve(answerReply);
      if (message.type === "panel:setConcept") return Promise.resolve({ ok: false, error: "refused" });
      return Promise.resolve({ ok: true, data: questions });
    });
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    try {
      cards.open();
      press(".quiz");
      await flush();
      press(".card-quiz .quiz-choice button");
      await flush();
      press(".card-quiz .next");
      await flush();
      press(".card-quiz .quiz-concept button");
      await flush();
      expect(quizText()).toContain(QUIZ_MARK_REFUSED_TEXT);
      expect(quizText()).not.toContain(QUIZ_MARKED_TEXT);
      expect(queryDeep(document, ".card-quiz .quiz-concept button")).not.toBeNull();
    } finally {
      cards.dispose();
    }
  });

  it("two concepts marked before either reply: the first reply still marks the first concept", async () => {
    const settles: Array<() => void> = [];
    const sendMessage = vi.fn((message: { type: string; questionId?: number }) => {
      if (message.type === "panel:miniQuizAnswer") {
        const concept = message.questionId === 1 ? { id: 7, label: "Kata" } : { id: 8, label: "Quiz" };
        return Promise.resolve({ ok: true, data: { correct: true, quote: "a form", right_index: 0, state: "learning", concept } });
      }
      if (message.type === "panel:setConcept") {
        return new Promise((resolve) => settles.push(() => resolve({ ok: true })));
      }
      return Promise.resolve({ ok: true, data: twoQuestions });
    });
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    try {
      cards.open();
      press(".quiz");
      await flush();
      press(".card-quiz .quiz-choice button");
      await flush();
      press(".card-quiz .next");
      await flush();
      press(".card-quiz .quiz-choice button");
      await flush();
      press(".card-quiz .next");
      await flush();
      const marks = queryAllDeep<HTMLButtonElement>(document, ".card-quiz .quiz-concept button");
      expect(marks).toHaveLength(2);
      marks[0].click();
      marks[1].click();
      await flush();
      settles[0]();
      await flush();
      const concepts = queryAllDeep(document, ".card-quiz .quiz-concept");
      expect(concepts[0].textContent).toContain(QUIZ_MARKED_TEXT);
      expect(concepts[1].textContent).not.toContain(QUIZ_MARKED_TEXT);
      settles[1]();
      await flush();
      expect(queryAllDeep(document, ".card-quiz .quiz-concept")[1].textContent).toContain(QUIZ_MARKED_TEXT);
    } finally {
      cards.dispose();
    }
  });

  it("a failed answer send shows the study message", async () => {
    const sendMessage = vi.fn((message: { type: string }) =>
      message.type === "panel:miniQuizAnswer"
        ? Promise.reject(new Error("boom"))
        : Promise.resolve({ ok: true, data: questions }),
    );
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    try {
      cards.open();
      press(".quiz");
      await flush();
      press(".card-quiz .quiz-choice button");
      await flush();
      expect(queryDeep(document, ".card-quiz .quiz-status")?.textContent).toBe(studyMessage(new Error("boom")));
    } finally {
      cards.dispose();
    }
  });

  it("an answer that arrives after Stop does not bring the quiz back", async () => {
    let answer: (reply: unknown) => void = () => undefined;
    const sendMessage = vi.fn((message: { type: string }) =>
      message.type === "panel:miniQuizAnswer"
        ? new Promise((resolve) => {
            answer = resolve;
          })
        : Promise.resolve({ ok: true, data: questions }),
    );
    const cards = mountCardHost(document, { sendMessage: sendMessage as never }, {});
    try {
      cards.open();
      press(".quiz");
      await flush();
      press(".card-quiz .quiz-choice button");
      press(".card-quiz .stop");
      answer(answerReply);
      await flush();
      expect(queryDeep(document, ".card-quiz")).toBeNull();
    } finally {
      cards.dispose();
    }
  });
});
