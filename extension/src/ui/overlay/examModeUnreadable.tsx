/**
 * Exam-mode unreadable notice: "This question cannot be read. Exam mode skips it." A small fixed
 * box shown while the reader cannot read the question on the page, rendered as a Preact component
 * inside the page's overlay shadow root. Shown once (a second call adds nothing) and removed when
 * the flag goes off. Text comes from the approved strings.
 */
import { render, type JSX } from "preact";
import { EXAM_MODE_TEXT } from "../strings";
import { OVERLAY_HOST_ID, overlayMount, overlayRoot } from "./shadowHost";

/** Element id of the notice; one notice per page. */
const NOTICE_ID = "kata-exam-unreadable";

/** The notice box, fixed at the bottom-left of the page. */
export function ExamUnreadable(): JSX.Element {
  return (
    <div
      id={NOTICE_ID}
      class="kata-exam-unreadable"
      role="status"
      style={{
        position: "fixed",
        bottom: "16px",
        left: "16px",
        zIndex: 2147483647,
        padding: "8px 12px",
        background: "#fff",
        border: "1px solid #888",
        font: "14px sans-serif",
      }}
    >
      {EXAM_MODE_TEXT.unreadableText}
    </div>
  );
}

/** Shows the notice in the page's overlay shadow root; a notice already shown is left as it is. */
export function showExamUnreadable(doc: Document): void {
  const root = overlayRoot(doc);
  if (root.shadow.querySelector(`#${NOTICE_ID}`) !== null) return;
  render(<ExamUnreadable />, overlayMount(doc));
}

/**
 * Removes the notice and the mount container overlayMount made for it, so repeated show and hide
 * leave no empty div in the shadow root. Creates no shadow host when none exists.
 */
export function hideExamUnreadable(doc: Document): void {
  const host = doc.getElementById(OVERLAY_HOST_ID);
  const container = host?.shadowRoot?.querySelector(`#${NOTICE_ID}`)?.parentElement;
  if (!container) return;
  render(null, container);
  container.remove();
}
