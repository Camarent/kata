import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderReview } from "../src/ui/panel/review";
import type { ReviewHandlers } from "../src/types";
import type { ReviewRow, ReviewState } from "../src/messages";
import type { ConceptRecord } from "../src/coreClientLearningRecord";
import type { ConceptEvidenceView } from "../src/sidepanelState";
import { DEFAULT_REVIEW_SORT } from "../src/coreClientTypes";

type EvidenceItem = ConceptRecord["evidence"][number];

const CONCEPT_ID = 10;
const LABEL = "Cache";

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("main");
  document.body.append(root);
});

afterEach(() => {
  root.remove();
});

function handlers(overrides: Partial<ReviewHandlers> = {}): ReviewHandlers {
  return { onSet: vi.fn(async () => undefined), ...overrides };
}

function row(state: ReviewState | null = "learning"): ReviewRow {
  return { conceptId: CONCEPT_ID, label: LABEL, state, evidence: "" };
}

function item(over: Partial<EvidenceItem> = {}): EvidenceItem {
  return {
    id: 1,
    kind: "explain_back",
    outcome: "correct",
    detail: "",
    asked: "",
    answer: "",
    from_state: null,
    to_state: null,
    time: "2026-03-01T10:00:00Z",
    ...over,
  };
}

function loaded(evidence: EvidenceItem[]): ConceptEvidenceView {
  const record: ConceptRecord = {
    label: LABEL,
    state: "learning",
    confidence: null,
    source: null,
    updated_at: null,
    evidence,
  };
  return { conceptId: CONCEPT_ID, record, error: null };
}

function draw(
  evidence: ConceptEvidenceView | null,
  overrides: Partial<ReviewHandlers> = {},
  state: ReviewState | null = "learning",
): ReviewHandlers {
  const h = handlers(overrides);
  renderReview(root, [row(state)], h, DEFAULT_REVIEW_SORT, false, evidence);
  return h;
}

function rowItem(): HTMLElement {
  const found = root.querySelector<HTMLElement>("li.review-row");
  if (found === null) throw new Error("no review row");
  return found;
}

function toggle(): HTMLButtonElement {
  const found = rowItem().querySelector<HTMLButtonElement>("button.evidence-toggle");
  if (found === null) throw new Error("no evidence toggle");
  return found;
}

function evidenceTexts(): string[] {
  return [...root.querySelectorAll(".evidence-text")].map((n) => n.textContent ?? "");
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("concept row evidence toggle", () => {
  it("toggle_names_the_state_and_starts_collapsed", () => {
    draw(null);
    expect(toggle().textContent).toBe("Learning evidence");
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(rowItem().querySelector(".concept-evidence")).toBeNull();
  });

  it("toggle_accessible_name_holds_the_concept", () => {
    draw(null);
    expect(toggle().getAttribute("aria-label")).toBe(`Evidence for ${LABEL}`);
  });

  it("toggle_press_asks_the_panel_for_this_concept", () => {
    const h = draw(null, { onToggleEvidence: vi.fn(async () => undefined) });
    toggle().click();
    expect(h.onToggleEvidence).toHaveBeenCalledWith(CONCEPT_ID);
  });

  it("open_evidence_sits_below_the_row_and_marks_the_toggle_expanded", () => {
    draw(loaded([item()]));
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(rowItem().querySelector(".concept-evidence")).not.toBeNull();
  });
});

describe("concept evidence list", () => {
  it("evidence_lists_newest_first_in_plain_words", () => {
    draw(
      loaded([
        item({ id: 1, kind: "mark", outcome: "set", to_state: "known", time: "2026-01-01T09:00:00Z" }),
        item({ id: 2, kind: "explain_back", outcome: "correct", time: "2026-03-01T09:00:00Z" }),
        item({ id: 3, kind: "cold_test", outcome: "wrong", time: "2026-02-01T09:00:00Z" }),
      ]),
    );
    expect(evidenceTexts()).toEqual(["Explained it: passed", "Cold test: failed", "You marked it Known"]);
  });

  it("evidence_line_shows_the_date_of_the_item", () => {
    draw(loaded([item({ time: "2026-03-01T09:00:00Z" })]));
    expect(root.querySelector(".evidence-date")?.textContent).toBe("2026-03-01");
  });

  it("evidence_unknown_kind_shows_the_general_line", () => {
    draw(loaded([item({ kind: "future_kind", outcome: "correct" })]));
    expect(evidenceTexts()).toEqual(["Recorded evidence."]);
  });

  it("evidence_known_kind_with_unknown_outcome_shows_the_general_line", () => {
    draw(loaded([item({ kind: "explain_back", outcome: "maybe" })]));
    expect(evidenceTexts()).toEqual(["Recorded evidence."]);
  });

  it("evidence_prototype_key_as_kind_or_outcome_shows_the_general_line", () => {
    draw(
      loaded([
        item({ id: 1, kind: "constructor", outcome: "correct" }),
        item({ id: 2, kind: "explain_back", outcome: "toString" }),
      ]),
    );
    expect(evidenceTexts()).toEqual(["Recorded evidence.", "Recorded evidence."]);
  });

  it("every_kind_and_outcome_the_core_sends_has_a_text", () => {
    // Kinds and outcomes as core/kata_core/storage/learning_record.py KINDS and OUTCOMES list them.
    const plainKinds = [
      "source_quiz",
      "study_quiz",
      "explain_back",
      "course",
      "exam",
      "project",
      "cold_test",
      "calibration",
      "transcript",
    ];
    const pairs: Array<[string, string]> = [
      ...plainKinds.flatMap((kind): Array<[string, string]> =>
        ["correct", "partial", "wrong", "skipped"].map((outcome) => [kind, outcome]),
      ),
      ["mark", "set"],
      ["mark", "cleared"],
      ["lower_answer", "lowered"],
      ["lower_answer", "kept"],
    ];
    draw(
      loaded(
        pairs.map(([kind, outcome], index) =>
          item({ id: index + 1, kind, outcome, to_state: "known" }),
        ),
      ),
    );
    const texts = evidenceTexts();
    expect(texts).toHaveLength(pairs.length);
    expect(texts).not.toContain("Recorded evidence.");
  });

  it("carried_trainer_mark_names_the_state_it_set", () => {
    draw(loaded([item({ kind: "course", outcome: "set", to_state: "learning" })]));
    expect(evidenceTexts()).toEqual(["Course check: marked Learning"]);
  });

  it("carried_trainer_mark_without_a_state_word_shows_the_general_line", () => {
    draw(loaded([item({ kind: "course", outcome: "set", to_state: null })]));
    expect(evidenceTexts()).toEqual(["Recorded evidence."]);
  });

  it("set_outcome_of_another_kind_shows_the_general_line", () => {
    draw(loaded([item({ kind: "study_quiz", outcome: "set", to_state: "known" })]));
    expect(evidenceTexts()).toEqual(["Recorded evidence."]);
  });

  it("state_change_line_names_from_and_to_state", () => {
    draw(loaded([item({ kind: "mark", outcome: "set", from_state: "learning", to_state: "known" })]));
    expect(root.querySelector(".evidence-change")?.textContent).toBe("Changed from Learning to Known.");
  });

  it("failed_answer_shows_its_question_and_given_answer", () => {
    draw(loaded([item({ kind: "cold_test", outcome: "wrong", asked: "What is TCP?", answer: "UDP" })]));
    expect(root.querySelector(".evidence-question")?.textContent).toBe("Question: What is TCP?");
    expect(root.querySelector(".evidence-answer")?.textContent).toBe("Your answer: UDP");
  });

  it("evidence_text_from_the_server_is_drawn_as_text_not_html", () => {
    const hostile = "<img src=x onerror=alert(1)>";
    draw(loaded([item({ kind: "cold_test", outcome: "wrong", asked: hostile })]));
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".evidence-question")?.textContent).toBe(`Question: ${hostile}`);
  });
});

describe("concept evidence load states", () => {
  it("loading_shows_its_own_line", () => {
    draw({ conceptId: CONCEPT_ID, record: null, error: null });
    expect(root.querySelector(".evidence-status")?.textContent).toBe("Loading the evidence.");
  });

  it("no_evidence_yet_shows_its_own_line", () => {
    draw(loaded([]));
    expect(root.querySelector(".evidence-status")?.textContent).toBe("No evidence yet.");
  });

  it("failed_load_shows_its_line_and_a_retry_button", () => {
    draw({ conceptId: CONCEPT_ID, record: null, error: "core unreachable" });
    expect(root.querySelector(".evidence-status")?.textContent).toBe("The evidence did not load.");
    expect(root.querySelector(".evidence-error")?.textContent).toBe("core unreachable");
    expect(root.querySelector(".evidence-retry")?.textContent).toBe("Retry");
  });

  it("retry_loads_the_evidence_again", () => {
    const h = draw(
      { conceptId: CONCEPT_ID, record: null, error: "core unreachable" },
      { onReloadEvidence: vi.fn(async () => undefined) },
    );
    root.querySelector<HTMLButtonElement>(".evidence-retry")?.click();
    expect(h.onReloadEvidence).toHaveBeenCalledWith(CONCEPT_ID);
  });
});

describe("concept evidence after a state change", () => {
  it("setting_a_state_while_evidence_is_open_loads_it_again", async () => {
    const h = draw(loaded([item()]), { onReloadEvidence: vi.fn(async () => undefined) }, "learning");
    root.querySelector<HTMLElement>(".review-menu .state-known")?.click();
    await flush();
    expect(h.onSet).toHaveBeenCalledWith(CONCEPT_ID, "known");
    expect(h.onReloadEvidence).toHaveBeenCalledWith(CONCEPT_ID);
  });

  it("setting_a_state_while_evidence_is_closed_hands_the_reload_to_the_handler", async () => {
    // The row always asks; the sidepanel handler ignores a concept whose evidence is not open.
    const h = draw(null, { onReloadEvidence: vi.fn(async () => undefined) }, "learning");
    root.querySelector<HTMLElement>(".review-menu .state-known")?.click();
    await flush();
    expect(h.onSet).toHaveBeenCalledWith(CONCEPT_ID, "known");
    expect(h.onReloadEvidence).toHaveBeenCalledWith(CONCEPT_ID);
  });

  it("opening_evidence_during_a_save_loads_it_once_after_the_save", async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const onReloadEvidence = vi.fn(async () => undefined);
    const h = draw(null, { onSet: vi.fn(() => pending), onReloadEvidence }, "learning");
    root.querySelector<HTMLElement>(".review-menu .state-known")?.click();
    // The owner opens this row's evidence while the save is still running.
    renderReview(root, [row("learning")], h, DEFAULT_REVIEW_SORT, false, loaded([item()]));
    finish();
    await flush();
    expect(onReloadEvidence).toHaveBeenCalledTimes(1);
    expect(onReloadEvidence).toHaveBeenCalledWith(CONCEPT_ID);
  });
});
