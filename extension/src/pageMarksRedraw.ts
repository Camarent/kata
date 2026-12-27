import { applyHighlights } from "./highlight";
import type { PageMarks } from "./pageMarks";
import type { OverlayHost } from "./overlayHost";

/** The one gate switch the draw step reads: the overlay may be attached only when this allows it. */
export interface OverlayGate {
  overlayAllowed(): boolean;
}

/**
 * Draws the page's current marks: highlights on `doc`, then the hover overlay when the gate allows it.
 * The caller wraps the call in `ownWrite` and clears the old drawing first when it replaces marks.
 */
export function redraw(
  doc: Document,
  marks: PageMarks,
  gate: OverlayGate,
  overlay?: OverlayHost,
): void {
  applyHighlights(doc, marks.current());
  if (gate.overlayAllowed()) overlay?.attach(doc, marks.current());
}
