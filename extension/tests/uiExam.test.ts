import { describe, expect, it, vi } from "vitest";
import type { ExamResult } from "../src/coreClientTypes";
import { renderExamResult } from "../src/ui/panel/examResult";
import { TEXT_EXAM_RESULT } from "../src/ui/strings";

const RESULT_HANDLERS = () => ({ onConfirm: vi.fn(), onOpenItems: vi.fn() });

function buttonWith(root: HTMLElement, label: string): HTMLElement {
  const found = [...root.querySelectorAll("wa-button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

const RESULT: ExamResult = {
  id: 7,
  origin: "web",
  taken_at: "2026-11-26T10:00:00Z",
  passed: true,
  score: 0.8,
  status: "pending",
  concepts: [
    { concept_id: 1, correct: true, confirmed: false },
    { concept_id: 2, correct: true, confirmed: true },
    { concept_id: 3, correct: false, confirmed: false },
  ],
};

describe("exam result, one test per inventory state", () => {
  it("loaded: one row per concept, in the order the core lists them, with the note above", () => {
    const box = renderExamResult({ result: RESULT, names: new Map([[1, "SYN"], [3, "FIN"]]) }, RESULT_HANDLERS());
    expect(box.querySelector("h2")?.textContent).toBe(TEXT_EXAM_RESULT[0]);
    expect(box.querySelector(".exam-known-explain")?.textContent).toBe(TEXT_EXAM_RESULT[3]);
    expect([...box.querySelectorAll(".exam-concepts li")].map((li) => li.textContent)).toEqual([
      `SYN ${TEXT_EXAM_RESULT[1]}`,
      `#2 ${TEXT_EXAM_RESULT[1]}`,
      `FIN ${TEXT_EXAM_RESULT[2]}`,
    ]);
  });

  it("loaded: each row carries a state chip, Known for right answers and Needs practice for wrong ones", () => {
    const box = renderExamResult({ result: RESULT }, RESULT_HANDLERS());
    // wa-badge, not span: the chip tint and border come from variables only wa-badge reads.
    expect([...box.querySelectorAll(".exam-row-known wa-badge.sg.known")].map((chip) => chip.textContent)).toEqual([
      TEXT_EXAM_RESULT[1],
      TEXT_EXAM_RESULT[1],
    ]);
    expect([...box.querySelectorAll(".exam-row-needs wa-badge.sg.learning")].map((chip) => chip.textContent)).toEqual([
      TEXT_EXAM_RESULT[2],
    ]);
  });

  it("loaded: on a wrong row the Needs practice chip comes before Open course items, as in the reference", () => {
    const box = renderExamResult({ result: RESULT, itemsCourse: true }, RESULT_HANDLERS());
    const row = box.querySelector(".exam-row-needs");
    const chip = row?.querySelector(".sg");
    const button = row?.querySelector(".exam-open-items");
    expect(chip).toBeTruthy();
    expect(button).toBeTruthy();
    expect(chip && button ? chip.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING : 0).toBeTruthy();
  });

  it("loaded: all wrong answers still draw the note and one row per concept", () => {
    const allWrong: ExamResult = { ...RESULT, concepts: [{ concept_id: 3, correct: false, confirmed: false }] };
    const box = renderExamResult({ result: allWrong, itemsCourse: true }, RESULT_HANDLERS());
    expect(box.querySelector(".exam-known-explain")?.textContent).toBe(TEXT_EXAM_RESULT[3]);
    expect([...box.querySelectorAll(".exam-concepts .sg")].map((chip) => chip.textContent)).toEqual([
      TEXT_EXAM_RESULT[2],
    ]);
  });

  it("loaded: Open course items sends the wrong concept ids", () => {
    const handlers = RESULT_HANDLERS();
    const box = renderExamResult({ result: RESULT, itemsCourse: true }, handlers);
    buttonWith(box, TEXT_EXAM_RESULT[4]).click();
    expect(handlers.onOpenItems).toHaveBeenCalledWith([3]);
  });

  it("loaded: Open course items sits on each wrong row and sends only that row's concept id", () => {
    const twoWrong: ExamResult = {
      ...RESULT,
      concepts: [
        { concept_id: 1, correct: true, confirmed: false },
        { concept_id: 3, correct: false, confirmed: false },
        { concept_id: 4, correct: false, confirmed: false },
      ],
    };
    const handlers = RESULT_HANDLERS();
    const box = renderExamResult({ result: twoWrong, itemsCourse: true }, handlers);
    expect(box.querySelectorAll(".exam-row-known .exam-open-items")).toHaveLength(0);
    const buttons = [...box.querySelectorAll<HTMLElement>(".exam-row-needs wa-button.exam-open-items")];
    expect(buttons).toHaveLength(2);
    buttons[1].click();
    expect(handlers.onOpenItems).toHaveBeenCalledWith([4]);
  });

  it("loaded: a refused Open course items shows its message under the list", () => {
    const box = renderExamResult({ result: RESULT, itemsCourse: true, openError: "Could not open the course items." }, RESULT_HANDLERS());
    expect(box.querySelector("p.exam-open-error")?.textContent).toBe("Could not open the course items.");
  });

  it("loaded: no refused Open course items means no error line", () => {
    const box = renderExamResult({ result: RESULT, itemsCourse: true }, RESULT_HANDLERS());
    expect(box.querySelector(".exam-open-error")).toBeNull();
  });

  it("loaded: a refused Done shows the confirm notice under Done; a clean Done shows none", () => {
    const refused = renderExamResult({ result: RESULT, failed: true }, RESULT_HANDLERS());
    expect(refused.querySelector("p.exam-confirm-error")?.textContent).toBe(
      "Could not confirm the result. Press Done to try again.",
    );
    const clean = renderExamResult({ result: RESULT }, RESULT_HANDLERS());
    expect(clean.querySelector(".exam-confirm-error")).toBeNull();
  });

  it("loaded: Open course items is absent when no listed course covers a wrong concept", () => {
    const box = renderExamResult({ result: RESULT, itemsCourse: false }, RESULT_HANDLERS());
    expect(box.querySelector(".exam-open-items")).toBeNull();
  });

  it("loaded: no wrong answers means no Needs practice block", () => {
    const allRight: ExamResult = { ...RESULT, concepts: [{ concept_id: 1, correct: true, confirmed: false }] };
    const box = renderExamResult({ result: allRight }, RESULT_HANDLERS());
    expect(box.querySelector(".exam-row-needs")).toBeNull();
    expect(box.querySelector(".exam-open-items")).toBeNull();
  });

  it("error: shows Could not load the result. and no confirm button", () => {
    const box = renderExamResult({ result: null }, RESULT_HANDLERS());
    expect(box.querySelector(".exam-result-error")?.textContent).toBe(TEXT_EXAM_RESULT[6]);
    expect(box.querySelector(".exam-done")).toBeNull();
  });

  it("D58: rendering and every other click write no mark; only Done confirms the pending right answers", () => {
    const handlers = RESULT_HANDLERS();
    const box = renderExamResult({ result: RESULT, itemsCourse: true }, handlers);
    expect(Object.keys(handlers).sort()).toEqual(["onConfirm", "onOpenItems"]);
    buttonWith(box, TEXT_EXAM_RESULT[4]).click();
    expect(handlers.onConfirm).not.toHaveBeenCalled();
    buttonWith(box, TEXT_EXAM_RESULT[5]).click();
    expect(handlers.onConfirm).toHaveBeenCalledTimes(1);
    expect(handlers.onConfirm).toHaveBeenCalledWith([1]);
  });
});
