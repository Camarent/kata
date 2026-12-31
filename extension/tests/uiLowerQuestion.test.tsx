import { render } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenQuestion } from "../src/coreClientLearningRecord";
import { LowerQuestionCard } from "../src/ui/panel/lowerQuestion";
import { type TodaySuggestion, TodayTab } from "../src/ui/panel/todayTab";
import { LOWER_QUESTION_COPY } from "../src/ui/strings";

/** A typed factory for an open question; overrides change one field. */
function makeQuestion(overrides: Partial<OpenQuestion> = {}): OpenQuestion {
  return {
    id: 1,
    concept_id: 7,
    label: "Binary search",
    kind: "source_quiz",
    outcome: "wrong",
    detail: "Missed the upper bound",
    asked: "How does binary search end?",
    answer: "It never ends",
    time: "2026-01-02T10:00:00Z",
    ...overrides,
  };
}

let root: HTMLDivElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  render(null, root);
  root.remove();
});

/** Renders the card with the given props and returns the mounted root. */
function draw(props: Parameters<typeof LowerQuestionCard>[0]): HTMLDivElement {
  render(<LowerQuestionCard {...props} />, root);
  return root;
}

/** The button whose text is the label, or fails the test when none has it. */
function buttonNamed(label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find((button) => button.textContent === label);
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
}

describe("lowering question card", () => {
  it("shows_concept_name_marked_known_failed_place_question_and_answer", () => {
    draw({ questions: [makeQuestion()], onAnswer: vi.fn(async () => {}) });

    expect(root.querySelector("h3")?.textContent).toBe("Binary search");
    expect(root.textContent).toContain(LOWER_QUESTION_COPY.markedKnown);
    expect(root.textContent).toContain("Failed in: Quiz on the source.");
    expect(root.textContent).toContain("How does binary search end?");
    expect(root.textContent).toContain("It never ends");
    expect(buttonNamed("Move to Learning")).toBeDefined();
    expect(buttonNamed("Keep as Known")).toBeDefined();
  });

  it("shows_detail_line_and_no_empty_label_when_question_text_is_missing", () => {
    draw({ questions: [makeQuestion({ asked: "", answer: "", detail: "Exam item 4 wrong" })] });

    expect(root.textContent).toContain("Exam item 4 wrong");
    expect(root.textContent).not.toContain(LOWER_QUESTION_COPY.question);
    expect(root.textContent).not.toContain(LOWER_QUESTION_COPY.yourAnswer);
    expect(root.querySelectorAll(".lower-question-label")).toHaveLength(0);
  });

  it("shows_one_question_oldest_first_and_the_count_of_the_rest", () => {
    const newer = makeQuestion({ id: 2, label: "Newer concept", time: "2026-03-01T10:00:00Z" });
    const older = makeQuestion({ id: 1, label: "Older concept", time: "2026-01-01T10:00:00Z" });
    draw({ questions: [newer, older] });

    expect(root.querySelector("h3")?.textContent).toBe("Older concept");
    expect(root.textContent).toContain(LOWER_QUESTION_COPY.more(1));
  });

  it("calls_answer_once_with_true_for_move_to_learning", async () => {
    const onAnswer = vi.fn(async () => {});
    draw({ questions: [makeQuestion({ id: 5 })], onAnswer });

    buttonNamed("Move to Learning").click();

    await vi.waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
    expect(onAnswer).toHaveBeenCalledWith(5, true);
  });

  it("calls_answer_once_with_false_for_keep_as_known", async () => {
    const onAnswer = vi.fn(async () => {});
    draw({ questions: [makeQuestion({ id: 5 })], onAnswer });

    buttonNamed("Keep as Known").click();

    await vi.waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(1));
    expect(onAnswer).toHaveBeenCalledWith(5, false);
  });

  it("disables_both_buttons_while_the_answer_call_runs", async () => {
    let finish: () => void = () => {};
    const onAnswer = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    draw({ questions: [makeQuestion()], onAnswer });

    buttonNamed("Move to Learning").click();

    await vi.waitFor(() => expect(buttonNamed("Keep as Known").disabled).toBe(true));
    expect(buttonNamed("Move to Learning").disabled).toBe(true);
    finish();
    await vi.waitFor(() => expect(buttonNamed("Keep as Known").disabled).toBe(false));
  });

  it("shows_a_refused_answer_in_an_alert_and_keeps_the_question", () => {
    draw({ questions: [makeQuestion()], error: "The core refused the answer" });

    const alert = root.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe("The core refused the answer");
    expect(root.querySelector("h3")?.textContent).toBe("Binary search");
  });

  it("draws_server_text_as_text_never_as_html", () => {
    draw({ questions: [makeQuestion({ answer: "<b>injected</b>" })] });

    expect(root.querySelector("b")).toBeNull();
    expect(root.textContent).toContain("<b>injected</b>");
  });

  it("reaches_both_buttons_by_keyboard_under_a_heading", () => {
    draw({ questions: [makeQuestion()] });

    expect(root.querySelector("section.lower-question h3")).not.toBeNull();
    for (const button of root.querySelectorAll("button")) {
      expect(button.type).toBe("button");
      expect(button.disabled).toBe(false);
      button.focus();
      expect(document.activeElement).toBe(button);
    }
  });

  it.each([
    ["source_quiz", "Failed in: Quiz on the source."],
    ["explain_back", "Failed in: Explained it."],
    ["cold_test", "Failed in: Cold test."],
    ["unknown_kind", "Failed answer."],
  ])("names_the_failed_check_in_plain_words_for_kind_%s", (kind, line) => {
    draw({ questions: [makeQuestion({ kind })] });

    expect(root.textContent).toContain(line);
    expect(root.textContent).not.toContain(kind);
  });

  it("renders_nothing_with_no_open_question", () => {
    draw({ questions: [] });

    expect(root.querySelector(".lower-question")).toBeNull();
  });

  it("sends_one_answer_when_the_button_is_pressed_twice_before_a_redraw", async () => {
    const onAnswer = vi.fn(
      () =>
        new Promise<void>(() => {
          // The call never settles here: the second press lands while it runs.
        }),
    );
    draw({ questions: [makeQuestion({ id: 5 })], onAnswer });

    const button = buttonNamed("Move to Learning");
    button.click();
    button.click();

    expect(onAnswer).toHaveBeenCalledTimes(1);
  });
});

describe("today tab with a lowering question", () => {
  const suggestion: TodaySuggestion = { text: "Rest today" };

  /** The first element matching the selector, or fails the test when none does. */
  function element(selector: string): Element {
    const found = root.querySelector(selector);
    if (found === null) throw new Error(`no element ${selector}`);
    return found;
  }

  it("shows_the_lowering_card_above_the_suggestion", () => {
    render(<TodayTab suggestion={suggestion} lowerQuestions={[makeQuestion()]} onOpen={vi.fn()} />, root);

    const card = element(".lower-question");
    const today = element(".today-suggestion");
    expect(card.compareDocumentPosition(today) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  });
});
