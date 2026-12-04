/**
 * Floating card, joke cloud: one joke from the server list, with a close button.
 * The joke text is set as text, never as markup. Button text comes from TEXT_JOKE_CLOUD.
 */
import type { JSX } from "preact";
import { TEXT_JOKE_CLOUD } from "../strings";
import { Btn } from "../jsx/Btn";

const [CLOSE] = TEXT_JOKE_CLOUD;

/** The joke card as a Preact component; `onClose` closes it. */
export function JokeCloud({ text, onClose }: { text: string; onClose: () => void }): JSX.Element {
  return (
    <div class="card joke-cloud">
      <p class="joke">{text}</p>
      <Btn label={CLOSE} onClick={onClose} cls="x" />
    </div>
  );
}
