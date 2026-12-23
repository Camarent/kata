import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MINI_QUIZ_TIMEOUT_MS, mountCardHost } from "../src/cardHost";
import { QUIZ_EMPTY_TEXT, QUIZ_RETRY_LABEL } from "../src/ui/quizStrings";
import { QUIZ_RUN_TEXT } from "../src/ui/strings";
import { queryDeep } from "./helpers/shadow";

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
      expect(queryDeep(document, ".card-quiz .quiz-questions")).toBeNull();
      expect(queryDeep(document, ".card-quiz .retry")?.textContent).toBe(
        QUIZ_RETRY_LABEL,
      );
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
});
