/**
 * Floating card, joke cloud: one joke from the server list, with a close button.
 * The joke text is set as text, never as markup. Button text comes from TEXT_JOKE_CLOUD.
 */
import type { JSX } from "preact";
import { TEXT_JOKE_CLOUD } from "../strings";

const [CLOSE] = TEXT_JOKE_CLOUD;

/** The joke card as a Preact component; `onClose` closes it. The close button sits in the header row beside the joke. */
export function JokeCloud({
  text,
  onClose,
}: {
  text: string;
  onClose: () => void;
}): JSX.Element {
  return (
    <div class="card joke-cloud">
      <header class="joke-head">
        <p class="joke">{text}</p>
        <button
          type="button"
          class="x"
          aria-label={CLOSE}
          title={CLOSE}
          onClick={onClose}
        >
          ×
        </button>
      </header>
    </div>
  );
}
