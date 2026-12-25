import { describe, expect, it, vi } from "vitest";
import {
  answerFailed,
  answered,
  choose,
  markedKnown,
  markRefused,
  next,
  startMark,
  startRun,
  type ChoiceRun,
} from "../src/ui/choiceQuizRun";
import { ChoiceQuiz } from "../src/ui/choiceQuiz";
import { mountPreactRoot } from "../src/ui/jsx/mount";
import type { MiniQuizAnswerOut } from "../src/coreClientTracks";
import type { MiniQuestion } from "../src/coreClientTypes";
import {
  QUIZ_MARKED_TEXT,
  QUIZ_MARK_KNOWN_LABEL,
  QUIZ_MARK_REFUSED_TEXT,
  QUIZ_NEXT_LABEL,
  quizResultText,
} from "../src/ui/quizStrings";

const QUESTIONS: MiniQuestion[] = [
  {
    id: 1,
    question: "What is a kata?",
    choices: ["a practised form", "a bird"],
    source_url: "https://example.test/kata",
    tier: 1,
    licence: "CC-BY",
  },
  {
    id: 2,
    question: "What is a dojo?",
    choices: ["a room to practise", "a meal"],
    source_url: "https://example.test/dojo",
    tier: 1,
    licence: "CC-BY",
  },
];

/** A checked answer; the concept is the one the answer names, or none. */
function answerOf(overrides: Partial<MiniQuizAnswerOut>): MiniQuizAnswerOut {
  return { correct: true, quote: "the quote", right_index: 0, state: "learning", ...overrides };
}

/** Runs one whole step chain: pick, answer back, next. */
function answerAndGoOn(run: ChoiceRun, choice: number, answer: MiniQuizAnswerOut): ChoiceRun {
  return next(answered(choose(run, choice), answer));
}

describe("choice quiz run steps", () => {
  it("a pick sends the answer and the buttons wait; a second pick while sending changes nothing", () => {
    const run = startRun(QUESTIONS);
    const sending = choose(run, 1);
    expect(sending.phase).toEqual({ kind: "sending", choice: 1 });
    expect(choose(sending, 0)).toBe(sending);
  });

  it("a right answer counts once and the next question comes after it", () => {
    const run = answerAndGoOn(startRun(QUESTIONS), 0, answerOf({ correct: true }));
    expect(run.right).toBe(1);
    expect(run.position).toBe(1);
    expect(run.phase).toEqual({ kind: "choosing" });
  });

  it("a wrong answer does not count", () => {
    const run = answered(choose(startRun(QUESTIONS), 1), answerOf({ correct: false, right_index: 0 }));
    expect(run.right).toBe(0);
  });

  it("a failed send keeps the question and lets the choice be made again", () => {
    const failed = answerFailed(choose(startRun(QUESTIONS), 1), "Try again later.");
    expect(failed.phase).toEqual({ kind: "failed", message: "Try again later." });
    expect(choose(failed, 0).phase).toEqual({ kind: "sending", choice: 0 });
  });

  it("the concepts of the answers are kept once each, and a run with none keeps none", () => {
    const concept = { id: 7, label: "kata" };
    const first = answerAndGoOn(startRun(QUESTIONS), 0, answerOf({ concept: { ...concept, state: "learning" } }));
    const second = answerAndGoOn(first, 0, answerOf({ concept: { ...concept, state: "learning" } }));
    expect(second.concepts).toEqual([concept]);
    expect(answerAndGoOn(startRun(QUESTIONS), 0, answerOf({ concept: null })).concepts).toEqual([]);
  });

  it("a Mark as Known press sends once: a second press while sending or after marking does nothing", () => {
    const run = startMark(startRun(QUESTIONS), 7);
    expect(run.marks[7]).toEqual({ kind: "sending" });
    expect(startMark(run, 7)).toBe(run);
    expect(startMark(markedKnown(run, 7), 7)).toEqual(markedKnown(run, 7));
  });

  it("a refused mark can be pressed again", () => {
    const refused = markRefused(startMark(startRun(QUESTIONS), 7), 7);
    expect(startMark(refused, 7).marks[7]).toEqual({ kind: "sending" });
  });
});

describe("choice quiz view", () => {
  it("each choice is a button; after a pick the buttons are off and the right and wrong picks are marked in text", () => {
    const sending = choose(startRun(QUESTIONS), 1);
    const answered_ = answered(sending, answerOf({ correct: false, right_index: 0, quote: "A kata is a form." }));
    const root = mountPreactRoot(ChoiceQuiz, {
      run: answered_,
      actions: { onChoose: vi.fn(), onNext: vi.fn(), onMarkKnown: vi.fn() },
    });
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>(".quiz-choice button"));
    expect(buttons).toHaveLength(2);
    expect(buttons.every((button) => button.disabled)).toBe(true);
    expect(root.textContent).toContain("Right answer");
    expect(root.textContent).toContain("Your pick, wrong");
    expect(root.textContent).toContain("Wrong.");
    expect(root.querySelector(".quiz-quote")?.textContent).toBe("A kata is a form.");
    expect(root.textContent).toContain("https://example.test/kata");
  });

  it("a choice button calls onChoose with its index and works from the keyboard as a button", () => {
    const onChoose = vi.fn();
    const root = mountPreactRoot(ChoiceQuiz, {
      run: startRun(QUESTIONS),
      actions: { onChoose, onNext: vi.fn(), onMarkKnown: vi.fn() },
    });
    const second = root.querySelectorAll<HTMLButtonElement>(".quiz-choice button")[1];
    expect(second?.tagName).toBe("BUTTON");
    second?.click();
    expect(onChoose).toHaveBeenCalledWith(1);
  });

  it("a failed send shows its message and the choices are on again", () => {
    const failed = answerFailed(choose(startRun(QUESTIONS), 0), "Could not reach the server.");
    const root = mountPreactRoot(ChoiceQuiz, {
      run: failed,
      actions: { onChoose: vi.fn(), onNext: vi.fn(), onMarkKnown: vi.fn() },
    });
    expect(root.textContent).toContain("Could not reach the server.");
    const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>(".quiz-choice button"));
    expect(buttons.some((button) => button.disabled)).toBe(false);
  });

  it("the result screen gives the right count and one Mark as Known per concept, sent through the action", () => {
    const onMarkKnown = vi.fn();
    const concept = { id: 7, label: "kata" };
    let run = answerAndGoOn(startRun(QUESTIONS), 0, answerOf({ concept: { ...concept, state: "learning" } }));
    run = answerAndGoOn(run, 1, answerOf({ correct: false, right_index: 0 }));
    const root = mountPreactRoot(ChoiceQuiz, {
      run,
      actions: { onChoose: vi.fn(), onNext: vi.fn(), onMarkKnown },
    });
    expect(root.textContent).toContain(quizResultText(1, 2));
    const marks = Array.from(root.querySelectorAll<HTMLButtonElement>(".quiz-concept button"));
    expect(marks.map((button) => button.textContent)).toEqual([QUIZ_MARK_KNOWN_LABEL]);
    marks[0]?.click();
    expect(onMarkKnown).toHaveBeenCalledWith(7);
  });

  it("without concepts the result screen has no Mark as Known button", () => {
    const run = answerAndGoOn(startRun(QUESTIONS), 0, answerOf({ concept: null }));
    const root = mountPreactRoot(ChoiceQuiz, {
      run: answerAndGoOn(run, 0, answerOf({ concept: null })),
      actions: { onChoose: vi.fn(), onNext: vi.fn(), onMarkKnown: vi.fn() },
    });
    expect(root.querySelector(".quiz-concept")).toBeNull();
  });

  it("a marked concept says it is marked; a refused send says so and keeps the button", () => {
    const concept = { id: 7, label: "kata" };
    const base = answerAndGoOn(startRun(QUESTIONS), 0, answerOf({ concept: { ...concept, state: "learning" } }));
    const endRun = answerAndGoOn(base, 0, answerOf({ concept: null }));
    const marked = mountPreactRoot(ChoiceQuiz, {
      run: markedKnown(endRun, 7),
      actions: { onChoose: vi.fn(), onNext: vi.fn(), onMarkKnown: vi.fn() },
    });
    expect(marked.textContent).toContain(QUIZ_MARKED_TEXT);
    expect(marked.querySelector(".quiz-concept button")).toBeNull();
    const refused = mountPreactRoot(ChoiceQuiz, {
      run: markRefused(endRun, 7),
      actions: { onChoose: vi.fn(), onNext: vi.fn(), onMarkKnown: vi.fn() },
    });
    expect(refused.textContent).toContain(QUIZ_MARK_REFUSED_TEXT);
    expect(refused.querySelector(".quiz-concept button")).not.toBeNull();
  });

  it("the Next button moves on from a verdict", () => {
    const onNext = vi.fn();
    const root = mountPreactRoot(ChoiceQuiz, {
      run: answered(choose(startRun(QUESTIONS), 0), answerOf({})),
      actions: { onChoose: vi.fn(), onNext, onMarkKnown: vi.fn() },
    });
    const nextButton = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => button.textContent === QUIZ_NEXT_LABEL,
    );
    nextButton?.click();
    expect(onNext).toHaveBeenCalledTimes(1);
  });
});
