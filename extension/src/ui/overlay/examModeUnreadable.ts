/**
 * Exam-mode unreadable notice: "This question cannot be read. Exam mode skips it." A small fixed box
 * shown while the reader cannot read the question on the page. Shown once (a second call adds
 * nothing) and removed when the flag goes off. Text comes from the approved strings.
 */
import { EXAM_MODE_TEXT } from "../strings";

/** Element id of the notice; one notice per page. */
const NOTICE_ID = "kata-exam-unreadable";

/** Shows the notice in `doc`; a notice already shown is left as it is. */
export function showExamUnreadable(doc: Document): void {
  if (doc.getElementById(NOTICE_ID)) return;
  const box = doc.createElement("div");
  box.id = NOTICE_ID;
  box.className = "kata-exam-unreadable";
  box.setAttribute("role", "status");
  box.textContent = EXAM_MODE_TEXT.unreadableText;
  box.style.cssText = "position:fixed;bottom:16px;left:16px;z-index:2147483647;padding:8px 12px;background:#fff;border:1px solid #888;font:14px sans-serif;";
  doc.body.append(box);
}

/** Removes the notice from `doc` when it is shown. */
export function hideExamUnreadable(doc: Document): void {
  doc.getElementById(NOTICE_ID)?.remove();
}
