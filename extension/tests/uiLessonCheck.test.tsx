import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "preact";
import { LessonCheck, type LessonCheckProps } from "../src/ui/panel/lessonCheck";
import { PATH_COPY } from "../src/ui/panel/pathCopy";
import type { PathOut } from "../src/coreClientPath";

type CheckQuestion = PathOut["lessons"][number]["check"][number];

function question(over: Partial<CheckQuestion> = {}): CheckQuestion {
  return {
    answered: false,
    choice: null,
    choices: ["Alpha", "Beta", "Gamma"],
    concept_id: 7,
    correct: null,
    index: 0,
    question: "Which letter comes first?",
    right_index: null,
    ...over,
  };
}

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
});

/** How many microtask turns a test waits for the state updates to settle. */
const SETTLE_TURNS = 10;

async function settle(): Promise<void> {
  for (let i = 0; i < SETTLE_TURNS; i++) await Promise.resolve();
}

function mount(over: Partial<LessonCheckProps> = {}): { onAnswer: ReturnType<typeof vi.fn> } {
  const onAnswer = vi.fn();
  const props: LessonCheckProps = {
    lessonId: 4,
    checks: [question()],
    knownConceptIds: [],
    off: false,
    onAnswer,
    ...over,
  };
  render(<LessonCheck {...props} />, root);
  return { onAnswer };
}

function button(label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find((item) => item.textContent === label);
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
}

function radios(): HTMLInputElement[] {
  return [...root.querySelectorAll<HTMLInputElement>("input[type=radio]")];
}

describe("LessonCheck", () => {
  it("draws one fieldset per question with its choices as radio inputs", () => {
    mount({ checks: [question(), question({ index: 1, question: "Second?", choices: ["One", "Two"] })] });
    expect(root.querySelectorAll("fieldset")).toHaveLength(2);
    expect(radios()).toHaveLength(5);
  });

  it("keeps the Answer button off until one choice is chosen, then calls onAnswer with lesson, question and choice", async () => {
    const { onAnswer } = mount();
    expect(button(PATH_COPY.lessons.check.answer).disabled).toBe(true);
    radios()[1]?.click();
    await settle();
    expect(button(PATH_COPY.lessons.check.answer).disabled).toBe(false);
    button(PATH_COPY.lessons.check.answer).click();
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith(0, 1);
  });

  it("shows nothing about the right answer before the answer", () => {
    mount();
    expect(root.textContent).not.toContain(PATH_COPY.lessons.check.right);
    expect(root.textContent).not.toContain(PATH_COPY.lessons.check.rightAnswer);
  });

  it("shows Right, the chosen and the right answer, and no second answer once answered", () => {
    mount({ checks: [question({ answered: true, choice: 0, correct: false, right_index: 2 })] });
    expect(root.textContent).toContain(PATH_COPY.lessons.check.wrong);
    expect(root.textContent).toContain(`${PATH_COPY.lessons.check.yourAnswer}: Alpha`);
    expect(root.textContent).toContain(`${PATH_COPY.lessons.check.rightAnswer}: Gamma`);
    expect(radios()).toHaveLength(0);
    expect(root.querySelector("button")).toBeNull();
  });

  it("says Right for a correct answer", () => {
    mount({ checks: [question({ answered: true, choice: 2, correct: true, right_index: 2 })] });
    expect(root.querySelector(".lesson-check-verdict")?.textContent).toBe(PATH_COPY.lessons.check.right);
  });

  it("says kata asks first on a wrong answer when the lesson has a known concept", () => {
    mount({ knownConceptIds: [7], checks: [question({ answered: true, choice: 0, correct: false, right_index: 1 })] });
    expect(root.textContent).toContain(PATH_COPY.lessons.check.askKnown);
  });

  it("does not say kata asks on a wrong answer when no concept is known", () => {
    mount({ knownConceptIds: [], checks: [question({ answered: true, choice: 0, correct: false, right_index: 1 })] });
    expect(root.textContent).not.toContain(PATH_COPY.lessons.check.askKnown);
  });

  it("draws a title and a choice with angle brackets as text, not markup", () => {
    mount({ checks: [question({ question: "<i>Title</i>", choices: ["<b>Choice</b>", "Other"] })] });
    expect(root.querySelector("i")).toBeNull();
    expect(root.querySelector("b")).toBeNull();
    expect(root.textContent).toContain("<i>Title</i>");
    expect(root.textContent).toContain("<b>Choice</b>");
  });

  it("turns the radio inputs and Answer off while off is set", () => {
    mount({ off: true });
    expect(radios().every((input) => input.disabled)).toBe(true);
    expect(button(PATH_COPY.lessons.check.answer).disabled).toBe(true);
  });
});
