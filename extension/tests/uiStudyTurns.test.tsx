import { describe, expect, it, vi } from "vitest";
import { mountPreact } from "../src/ui/jsx/mount";
import {
  ExplainBackTurn,
  QuizTurn,
  type ExplainBackGrade,
  type QuizGrade,
  type TurnSubmit,
} from "../src/ui/studyTurns";
import { studyMessage } from "../src/ui/userMessage";

const GRADED_EXPLAIN: ExplainBackGrade = {
  covered: ["Pins the cache key"],
  missed: ["Names the eviction rule"],
  followUp: "What evicts the oldest entry?",
  quote: "Entries leave the cache when it is full.",
};

const GRADED_QUIZ: QuizGrade = {
  verdict: "Correct",
  quote: "The cache evicts the oldest entry first.",
};

function button(root: HTMLElement, selector: string): HTMLButtonElement {
  const found = root.querySelector(selector);
  if (!(found instanceof HTMLButtonElement))
    throw new Error(`no button ${selector}`);
  return found;
}

function field(root: HTMLElement): HTMLTextAreaElement | HTMLInputElement {
  const found = root.querySelector(".study-turn-answer");
  if (!(
    found instanceof HTMLTextAreaElement || found instanceof HTMLInputElement
  )) {
    throw new Error("no answer field");
  }
  return found;
}

function typeAnswer(root: HTMLElement, text: string): void {
  const input = field(root);
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

/** Preact renders a typed value on a later tick; the click must see that render. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function statusText(root: HTMLElement): string | null {
  return root.querySelector(".study-turn-status")?.textContent ?? null;
}

function listItems(root: HTMLElement, selector: string): string[] {
  return Array.from(
    root.querySelectorAll(`${selector} li`),
    (item) => item.textContent ?? "",
  );
}

function quoteText(root: HTMLElement): string | null {
  return root.querySelector(".study-turn-quote")?.textContent ?? null;
}

describe("ExplainBackTurn", () => {
  it("renders the explanation box and the check button", () => {
    const root = mountPreact(ExplainBackTurn, {
      grade: null,
      submit: () => Promise.resolve(),
    });
    expect(root.querySelector("textarea.study-turn-answer")).not.toBeNull();
    expect(button(root, ".study-turn-submit").textContent).toBe(
      "Check my explanation",
    );
  });

  it("calls submit with the typed explanation", async () => {
    const submit = vi.fn<TurnSubmit>(() => Promise.resolve());
    const root = mountPreact(ExplainBackTurn, { grade: null, submit });
    typeAnswer(root, "The cache drops its oldest entry");
    await settle();
    button(root, ".study-turn-submit").click();
    expect(submit).toHaveBeenCalledWith("The cache drops its oldest entry");
  });

  it("shows no quote before the answer is graded", () => {
    const root = mountPreact(ExplainBackTurn, {
      grade: null,
      submit: () => Promise.resolve(),
    });
    expect(quoteText(root)).toBeNull();
  });

  it("shows the point quote, covered, missed and follow-up after a graded answer", () => {
    const root = mountPreact(ExplainBackTurn, {
      grade: GRADED_EXPLAIN,
      submit: () => Promise.resolve(),
    });
    expect(quoteText(root)).toBe("Entries leave the cache when it is full.");
    expect(listItems(root, ".study-turn-covered")).toEqual([
      "Pins the cache key",
    ]);
    expect(listItems(root, ".study-turn-missed")).toEqual([
      "Names the eviction rule",
    ]);
    expect(root.querySelector(".study-turn-follow-up")?.textContent).toBe(
      "Follow-up question: What evicts the oldest entry?",
    );
  });

  it("skips the covered and missed lists when they are empty", () => {
    const root = mountPreact(ExplainBackTurn, {
      grade: { ...GRADED_EXPLAIN, covered: [], missed: [] },
      submit: () => Promise.resolve(),
    });
    expect(root.querySelector(".study-turn-covered")).toBeNull();
    expect(root.querySelector(".study-turn-missed")).toBeNull();
  });

  it("renders the stylesheet built from the design tokens", () => {
    const root = mountPreact(ExplainBackTurn, {
      grade: null,
      submit: () => Promise.resolve(),
    });
    const css = root.querySelector("style")?.textContent ?? "";
    expect(css).toContain("var(--color-text)");
    expect(css).toContain(".study-turn-quote");
  });

  it("shows the pending state and disables the button while the answer is sent", async () => {
    const submit = vi.fn<TurnSubmit>(() => new Promise<void>(() => undefined));
    const root = mountPreact(ExplainBackTurn, { grade: null, submit });
    button(root, ".study-turn-submit").click();
    await vi.waitFor(() => expect(statusText(root)).toBe("Checking..."));
    expect(button(root, ".study-turn-submit").disabled).toBe(true);
  });

  it("shows the shared error text when the send fails", async () => {
    const failure = new Error("core refused");
    const submit = vi.fn<TurnSubmit>(() => Promise.reject(failure));
    const root = mountPreact(ExplainBackTurn, { grade: null, submit });
    button(root, ".study-turn-submit").click();
    const expected = studyMessage(failure);
    await vi.waitFor(() => expect(statusText(root)).toBe(expected));
  });
});

describe("QuizTurn", () => {
  it("renders the question, the answer box and the check button", () => {
    const root = mountPreact(QuizTurn, {
      question: "Which entry leaves first?",
      grade: null,
      submit: () => Promise.resolve(),
      onNext: () => undefined,
    });
    expect(root.querySelector(".study-turn-question")?.textContent).toBe(
      "Which entry leaves first?",
    );
    expect(root.querySelector("input.study-turn-answer")).not.toBeNull();
    expect(button(root, ".study-turn-submit").textContent).toBe("Check answer");
  });

  it("calls submit with the typed answer", async () => {
    const submit = vi.fn<TurnSubmit>(() => Promise.resolve());
    const root = mountPreact(QuizTurn, {
      question: "Which entry leaves first?",
      grade: null,
      submit,
      onNext: () => undefined,
    });
    typeAnswer(root, "the oldest");
    await settle();
    button(root, ".study-turn-submit").click();
    expect(submit).toHaveBeenCalledWith("the oldest");
  });

  it("shows no quote before the answer is graded", () => {
    const root = mountPreact(QuizTurn, {
      question: "Which entry leaves first?",
      grade: null,
      submit: () => Promise.resolve(),
      onNext: () => undefined,
    });
    expect(quoteText(root)).toBeNull();
  });

  it("shows the verdict and the point quote after a graded answer", () => {
    const root = mountPreact(QuizTurn, {
      question: "Which entry leaves first?",
      grade: GRADED_QUIZ,
      submit: () => Promise.resolve(),
      onNext: () => undefined,
    });
    expect(root.querySelector(".study-turn-verdict")?.textContent).toBe(
      "Correct",
    );
    expect(quoteText(root)).toBe("The cache evicts the oldest entry first.");
  });

  it("calls onNext from the Next button after a graded answer", () => {
    const onNext = vi.fn<() => void>();
    const root = mountPreact(QuizTurn, {
      question: "Which entry leaves first?",
      grade: GRADED_QUIZ,
      submit: () => Promise.resolve(),
      onNext,
    });
    button(root, ".study-turn-next").click();
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it("shows the pending state while the answer is sent", async () => {
    const submit = vi.fn<TurnSubmit>(() => new Promise<void>(() => undefined));
    const root = mountPreact(QuizTurn, {
      question: "Which entry leaves first?",
      grade: null,
      submit,
      onNext: () => undefined,
    });
    button(root, ".study-turn-submit").click();
    await vi.waitFor(() => expect(statusText(root)).toBe("Checking..."));
  });

  it("shows the shared error text when the send fails", async () => {
    const failure = new Error("core refused");
    const submit = vi.fn<TurnSubmit>(() => Promise.reject(failure));
    const root = mountPreact(QuizTurn, {
      question: "Which entry leaves first?",
      grade: null,
      submit,
      onNext: () => undefined,
    });
    button(root, ".study-turn-submit").click();
    const expected = studyMessage(failure);
    await vi.waitFor(() => expect(statusText(root)).toBe(expected));
  });
});
