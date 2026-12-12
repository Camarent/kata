import { describe, expect, it, vi } from "vitest";
import type { ExamResult } from "../src/coreClientTypes";
import { renderExamResult } from "../src/ui/panel/examResult";
import { positionText, renderExamRun } from "../src/ui/panel/examRun";
import { TEXT_EXAM_RESULT, TEXT_EXAM_RUN } from "../src/ui/strings";

const RUN_HANDLERS = () => ({ onAnswer: vi.fn(), onNext: vi.fn(), onFinish: vi.fn(), onLeave: vi.fn() });
const RESULT_HANDLERS = () => ({ onConfirm: vi.fn(), onOpenItems: vi.fn() });

function buttonWith(root: HTMLElement, label: string): HTMLElement {
  const found = [...root.querySelectorAll("wa-button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

const QUESTION = {
  kind: "question" as const,
  index: 2,
  total: 10,
  prompt: "Which flag starts the handshake?",
  choices: ["SYN", "ACK", "FIN"],
  selected: null,
  last: false,
};

describe("exam run, one test per inventory state", () => {
  it("question: shows the position, source, prompt and choices; Next follows", () => {
    const handlers = RUN_HANDLERS();
    const box = renderExamRun(QUESTION, handlers);
    expect(box.querySelector("h2")?.textContent).toBe(TEXT_EXAM_RUN[0]);
    expect(box.querySelector(".exam-position")?.textContent).toBe("Question 2 of 10");
    expect(box.querySelector(".exam-source")?.textContent).toBe(TEXT_EXAM_RUN[2]);
    expect(box.querySelector(".exam-prompt")?.textContent).toBe(QUESTION.prompt);
    expect(box.querySelectorAll(".exam-choices input[type=radio]")).toHaveLength(3);
    buttonWith(box, TEXT_EXAM_RUN[3]).click();
    expect(handlers.onNext).toHaveBeenCalledTimes(1);
  });

  it("position text fills index and total into the pinned template", () => {
    expect(positionText(2, 10)).toBe("Question 2 of 10");
    expect(positionText(10, 10)).toBe("Question 10 of 10");
  });

  it("question: choosing a radio reports its index", () => {
    const handlers = RUN_HANDLERS();
    const box = renderExamRun(QUESTION, handlers);
    const radios = box.querySelectorAll<HTMLInputElement>(".exam-choices input[type=radio]");
    radios[1].checked = true;
    radios[1].dispatchEvent(new Event("change"));
    expect(handlers.onAnswer).toHaveBeenCalledWith(1);
  });

  it("last question: shows Finish exam instead of Next and calls onFinish", () => {
    const handlers = RUN_HANDLERS();
    const box = renderExamRun({ ...QUESTION, last: true }, handlers);
    expect(box.querySelector("wa-button.exam-next")).toBeNull();
    buttonWith(box, TEXT_EXAM_RUN[4]).click();
    expect(handlers.onFinish).toHaveBeenCalledTimes(1);
  });

  it("error: shows Could not load the exam. and Leave exam calls onLeave", () => {
    const handlers = RUN_HANDLERS();
    const box = renderExamRun({ kind: "error" }, handlers);
    expect(box.querySelector(".exam-error")?.textContent).toBe(TEXT_EXAM_RUN[6]);
    buttonWith(box, TEXT_EXAM_RUN[5]).click();
    expect(handlers.onLeave).toHaveBeenCalledTimes(1);
  });

  it("focus off: shows the focus-mode notice and no question", () => {
    const box = renderExamRun({ kind: "focus-off" }, RUN_HANDLERS());
    expect(box.querySelector(".exam-focus-off")?.textContent).toBe(TEXT_EXAM_RUN[7]);
    expect(box.querySelector(".exam-prompt")).toBeNull();
  });
});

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
