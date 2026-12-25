import { describe, expect, it, vi } from "vitest";
import { mountPreactRoot } from "../src/ui/jsx/mount";
import { CardStudyQuiz, type StudyQuizApi } from "../src/ui/card/cardStudyQuiz";
import type {
  StudyGradeOut,
  StudyQuizAnswerOut,
  StudyQuizOut,
} from "../src/coreClientStudy";

const QUIZ: StudyQuizOut = {
  id: 3,
  items: [
    {
      attempt_id: null,
      point_id: 1,
      pos: 0,
      qtype: "recall",
      question_text: "What is conduction?",
    },
    {
      attempt_id: null,
      point_id: 2,
      pos: 1,
      qtype: "recall",
      question_text: "What is convection?",
    },
  ],
};

const GRADED: StudyQuizAnswerOut = {
  ask_id: null,
  attempt_id: 1,
  quote: "the point quote",
  status: "graded",
  verdict: "correct",
};

/** Flushes pending Preact renders and resolved promises. */
const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/** Instant wait between grade reads, so a test never waits on a real timer. */
const noWait = (): Promise<void> => Promise.resolve();

/** Types an answer and presses Check answer. */
async function answer(root: HTMLElement, text: string): Promise<void> {
  const box = root.querySelector<HTMLInputElement>(".study-turn-answer");
  if (!box) throw new Error("no quiz answer box");
  box.value = text;
  box.dispatchEvent(new Event("input"));
  await flush();
  root.querySelector<HTMLButtonElement>(".study-turn-submit")?.click();
}

/** Waits until the element matching the selector shows the text: the view loads and renders in steps. */
async function shows(
  root: HTMLElement,
  selector: string,
  text: string,
): Promise<void> {
  await vi.waitFor(() => {
    if (root.querySelector(selector)?.textContent !== text)
      throw new Error(`not yet: ${selector} ${text}`);
  });
}

/** Presses the button with the given text. */
function press(root: HTMLElement, label: string): void {
  const button = [...root.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );
  if (!button) throw new Error(`no button ${label}`);
  button.click();
}

function fakeApi(overrides: Partial<StudyQuizApi> = {}): {
  api: StudyQuizApi;
  answerItem: ReturnType<typeof vi.fn>;
} {
  const answerItem = vi.fn(async () => GRADED);
  const api: StudyQuizApi = {
    getStudyQuiz: vi.fn(async () => QUIZ),
    answerStudyQuizItem: answerItem,
    getStudyGrade: vi.fn(),
    ...overrides,
  };
  return { api, answerItem };
}

describe("CardStudyQuiz", () => {
  it("shows the first question with its number, sends the answer to its own position, and lists the result", async () => {
    const { api, answerItem } = fakeApi();
    const root = mountPreactRoot(CardStudyQuiz, {
      api,
      quizId: 3,
      delay: noWait,
    });
    await shows(root, ".quiz-progress", "Question 1 of 2");
    expect(root.querySelector(".question")?.textContent).toBe(
      "What is conduction?",
    );
    await answer(root, "heat");
    await shows(root, ".study-turn-verdict", "correct");
    expect(answerItem).toHaveBeenCalledWith(3, 0, { answer: "heat" });
    press(root, "Next");
    await shows(root, ".quiz-progress", "Question 2 of 2");
    expect(answerItem).toHaveBeenCalledTimes(1);
    await answer(root, "mixing");
    await shows(root, ".study-turn-verdict", "correct");
    expect(answerItem).toHaveBeenLastCalledWith(3, 1, { answer: "mixing" });
    press(root, "Next");
    await vi.waitFor(() => {
      if (root.querySelector(".quiz-results") === null)
        throw new Error("no result list yet");
    });
    const results = [...root.querySelectorAll(".quiz-results li")].map(
      (li) => li.textContent,
    );
    expect(results).toEqual([
      "What is conduction?: correct",
      "What is convection?: correct",
    ]);
  });

  it("shows the not-graded notice and keeps the question open when the answer has no ask id", async () => {
    const unsaved: StudyQuizAnswerOut = {
      ask_id: null,
      attempt_id: null,
      quote: "",
      status: "pending",
      verdict: null,
    };
    const { api } = fakeApi({
      answerStudyQuizItem: vi.fn(async () => unsaved),
    });
    const root = mountPreactRoot(CardStudyQuiz, {
      api,
      quizId: 3,
      delay: noWait,
    });
    await shows(root, ".quiz-progress", "Question 1 of 2");
    await answer(root, "heat");
    await shows(
      root,
      ".quiz-error",
      "This answer could not be graded. Answer it again.",
    );
    expect(root.querySelector(".quiz-progress")?.textContent).toBe(
      "Question 1 of 2",
    );
  });

  it("says there is nothing to quiz yet when the quiz has no items", async () => {
    const { api } = fakeApi({
      getStudyQuiz: vi.fn(async () => ({ id: 3, items: [] })),
    });
    const root = mountPreactRoot(CardStudyQuiz, {
      api,
      quizId: 3,
      delay: noWait,
    });
    await vi.waitFor(() => {
      if (root.querySelector(".quiz-empty") === null)
        throw new Error("still loading");
    });
    expect(root.querySelector(".quiz-empty")?.textContent).toBe(
      "There is nothing to quiz yet. Kata only asks about pages you have scanned.",
    );
  });

  it("shows Retry when the quiz fails to load, and Retry reads it again", async () => {
    const read = vi
      .fn<(quizId: number) => Promise<StudyQuizOut>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(QUIZ);
    const { api } = fakeApi({ getStudyQuiz: read });
    const root = mountPreactRoot(CardStudyQuiz, {
      api,
      quizId: 3,
      delay: noWait,
    });
    await vi.waitFor(() => {
      if (root.querySelector(".quiz-error") === null)
        throw new Error("no error yet");
    });
    press(root, "Retry");
    await shows(root, ".question", "What is conduction?");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shows the waiting line while a pending grade is read, then the verdict", async () => {
    const pending: StudyQuizAnswerOut = {
      ask_id: 9,
      attempt_id: null,
      quote: "",
      status: "pending",
      verdict: null,
    };
    // The first read is still pending; the second waits until the test releases it.
    let release: (out: StudyGradeOut) => void = () => undefined;
    const secondRead = new Promise<StudyGradeOut>((resolve) => {
      release = resolve;
    });
    const { api } = fakeApi({
      answerStudyQuizItem: vi.fn(async () => pending),
      getStudyGrade: vi
        .fn()
        .mockResolvedValueOnce({
          ask_id: 9,
          attempt_id: 1,
          quote: "",
          status: "pending",
          verdict: null,
        })
        .mockReturnValueOnce(secondRead),
    });
    const root = mountPreactRoot(CardStudyQuiz, {
      api,
      quizId: 3,
      delay: noWait,
    });
    await shows(root, ".quiz-progress", "Question 1 of 2");
    await answer(root, "heat");
    await shows(root, ".study-turn-status", "Checking...");
    expect(root.querySelector(".study-turn-verdict")).toBeNull();
    release({
      ask_id: 9,
      attempt_id: 1,
      quote: "q",
      status: "graded",
      verdict: "partial",
    });
    await shows(root, ".study-turn-verdict", "partial");
    expect(root.querySelector(".study-turn-status")).toBeNull();
  });
});
