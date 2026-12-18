// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import { EM_CSS } from "../src/ui/panel/emCss";
import { renderExamEntry } from "../src/ui/panel/examEntry";
import { renderExamModeProposals, type ExamModeProposalRow } from "../src/ui/panel/examModeProposals";
import { renderExamModeResult, type ExamModeResultProps } from "../src/ui/panel/examModeResult";
import { EXAM_MODE_TEXT, TEXT_EXAM_RESULT_ENTRY } from "../src/ui/strings";

const ROWS: ExamModeProposalRow[] = [{ key: "k1", name: "TCP handshake", decision: null }];

const RESULT_PROPS: ExamModeResultProps = {
  topics: [{ id: 1, name: "TCP handshake", picked: false }],
  weakPoints: [],
  score: "7/10",
  resultDate: "2026-11-20",
  passed: null,
  notAnalysed: 0,
};

function handlers() {
  return { onConfirm: vi.fn(), onDismiss: vi.fn() };
}

function resultHandlers() {
  return { onSave: vi.fn(), onDone: vi.fn() };
}

function entryHandlers() {
  return { onSave: vi.fn(), onCancel: vi.fn() };
}

/** The label that wraps the given input, or null when the input has none. */
function wrappingLabel(input: HTMLInputElement): HTMLLabelElement | null {
  return input.closest("label");
}

describe("exam mode proposals screen", () => {
  it("draws the concept name and the state as separate elements, in one row", () => {
    const row = renderExamModeProposals(ROWS, handlers()).querySelector<HTMLElement>(".em-proposal");
    const name = row?.querySelector<HTMLElement>(".em-prop-name");
    const state = row?.querySelector<HTMLElement>(".state");
    expect(name?.textContent).toBe("TCP handshake");
    expect(state?.textContent).toBe(EXAM_MODE_TEXT.propNeedsPractice);
    expect(name).not.toBe(state);
    expect(state?.parentElement).toBe(name?.parentElement);
  });

  it("separates the name from the state with a separator element, never one text run", () => {
    const row = renderExamModeProposals(ROWS, handlers()).querySelector<HTMLElement>(".em-proposal");
    expect(row?.querySelector(".em-prop-name")?.textContent).toBe("TCP handshake");
    expect(row?.querySelector(".em-prop-sep")?.textContent).toBe("·");
    expect(row?.querySelector(".em-prop-needs-practice")?.textContent).toBe(EXAM_MODE_TEXT.propNeedsPractice);
  });
});

describe("exam mode result and exam result entry radios and score", () => {
  it("result: each radio sits inside a label with its text", () => {
    const box = renderExamModeResult(RESULT_PROPS, resultHandlers());
    const radios = [...box.querySelectorAll<HTMLInputElement>("input[name=passed]")];
    expect(radios.map((r) => wrappingLabel(r)?.textContent)).toEqual([
      EXAM_MODE_TEXT.resultPassed,
      EXAM_MODE_TEXT.resultNotPassed,
    ]);
  });

  it("entry: each radio sits inside a label with its text", () => {
    const box = renderExamEntry({ failed: false }, entryHandlers());
    const radios = [...box.querySelectorAll<HTMLInputElement>("input[name=passed]")];
    expect(radios.map((r) => wrappingLabel(r)?.textContent)).toEqual([
      TEXT_EXAM_RESULT_ENTRY[2],
      TEXT_EXAM_RESULT_ENTRY[3],
    ]);
  });

  it("result: the score input has a label with the Score text", () => {
    const box = renderExamModeResult(RESULT_PROPS, resultHandlers());
    const score = box.querySelector<HTMLInputElement>("input[name=score]");
    if (!score) throw new Error("no score input");
    expect(wrappingLabel(score)?.textContent).toBe(EXAM_MODE_TEXT.resultScore);
  });

  it("entry: the score input has a label with the Score text", () => {
    const box = renderExamEntry({ failed: false }, entryHandlers());
    const score = box.querySelector<HTMLInputElement>("input[name=score]");
    if (!score) throw new Error("no score input");
    expect(wrappingLabel(score)?.textContent).toBe(TEXT_EXAM_RESULT_ENTRY[4]);
  });
});

describe("exam mode button separation", () => {
  it("EM_CSS gives the Confirm, Dismiss, Save result and Cancel buttons a border token", () => {
    expect(EM_CSS).toMatch(/\.em-proposals wa-button[^{]*\{[^}]*border: 1px solid var\(--color-border\)/);
    expect(EM_CSS).toMatch(/\.em-result-save[^{]*\{[^}]*border: 1px solid var\(--color-border\)/);
    expect(EM_CSS).toMatch(/\.exam-entry \.save-result[^{]*\{[^}]*border: 1px solid var\(--color-border\)/);
    expect(EM_CSS).toMatch(/\.exam-entry \.cancel[^{]*\{[^}]*border: 1px solid var\(--color-border\)/);
  });

  it("EM_CSS uses tokens only, no hex colour", () => {
    expect(EM_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
