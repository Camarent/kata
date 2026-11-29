import { button, el } from "../dom";
import { EXAM_MODE_TEXT } from "../strings";

/** One exam-mode proposal row: its key, its concept name and the decision already taken, if any. */
export interface ExamModeProposalRow {
  key: string;
  name: string;
  decision: "confirmed" | "dismissed" | null;
}

/** Actions of the exam-mode proposals screen. The panel only reports the choice; core creates nothing here. */
export interface ExamModeProposalsHandlers {
  onConfirm: (key: string) => void;
  onDismiss: (key: string) => void;
}

/**
 * Exam-mode proposals: one row per proposal with its name and the Needs practice label, then
 * Confirm and Dismiss. A row with a decision shows the decision and no buttons; core treats a
 * repeat call as a no-op, so a decided row is never sent again from here.
 */
export function renderExamModeProposals(
  rows: ExamModeProposalRow[],
  handlers: ExamModeProposalsHandlers,
): HTMLElement {
  const screen = el("section", undefined, "em-proposals");
  const list = el("ul", undefined, "em-proposal-list");
  for (const row of rows) {
    const item = el("li", undefined, "em-proposal");
    item.append(
      el("span", row.name, "em-prop-name"),
      el("span", EXAM_MODE_TEXT.propNeedsPractice, "em-prop-needs-practice"),
    );
    if (row.decision === null) {
      item.append(
        button(EXAM_MODE_TEXT.propConfirm, () => handlers.onConfirm(row.key), "em-prop-confirm"),
        button(EXAM_MODE_TEXT.propDismiss, () => handlers.onDismiss(row.key), "em-prop-dismiss"),
      );
    } else {
      const label = row.decision === "confirmed" ? EXAM_MODE_TEXT.propConfirm : EXAM_MODE_TEXT.propDismiss;
      item.append(el("span", label, `em-prop-decision em-prop-${row.decision}`));
    }
    list.append(item);
  }
  screen.append(list);
  return screen;
}
