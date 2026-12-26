/**
 * Header row shared by the floating card screens: the title slot (the caller's title element or
 * elements) and the close cross. Text comes from TEXT_CARD_MAIN.
 */
import { TEXT_CARD_MAIN } from "../strings";
import type { ComponentChild, JSX } from "preact";

/** The header cross label, the same on every card. */
const COLLAPSE = TEXT_CARD_MAIN[10];

/** The card header: the caller's title in the title slot, then the cross that closes the card. */
export function CardHead({
  title,
  onClose,
}: {
  title: ComponentChild;
  onClose(): void;
}): JSX.Element {
  return (
    <div class="card-head">
      {title}
      <button
        type="button"
        class="x"
        aria-label={COLLAPSE}
        onClick={() => onClose()}
      >
        ×
      </button>
    </div>
  );
}
