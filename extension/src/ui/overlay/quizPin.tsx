/**
 * Section quiz pin: the inline offer on a page section ("Quiz this section" with its question
 * count), rendered as a Preact component inside the page's overlay shadow root. Hidden in focus
 * mode and when the section has no new concepts. Text comes from the approved strings.
 */
import { render, type JSX } from "preact";
import { QUIZ_RUN_TEXT, TEXT_INLINE_QUIZ_PIN } from "../strings";
import { overlayMount } from "./shadowHost";

const [LABEL, COUNT] = TEXT_INLINE_QUIZ_PIN;
const OFFLINE = QUIZ_RUN_TEXT.offline;

/** Inputs of the section quiz pin: the section's new concept count, focus mode and the core state. */
export interface QuizPinProps {
  newConceptCount: number;
  focus: boolean;
  offline: boolean;
  /** True while exam mode is on: no quiz pin is drawn. Default: not blocked. */
  blocked?: boolean;
}

/** Callback of the section quiz pin: start a mini quiz for this section only. */
export interface QuizPinActions {
  onStart(): void;
}

/**
 * Section quiz pin card: "Quiz this section" with "5 questions", and the offline notice with the
 * button disabled. Renders nothing in focus mode, in exam mode (`blocked`) or with no new concepts.
 */
export function QuizPin(props: QuizPinProps & { actions: QuizPinActions }): JSX.Element | null {
  if (props.blocked || props.focus || props.newConceptCount <= 0) return null;
  return (
    <div class="kata-quiz-pin">
      <button type="button" class="btn" disabled={props.offline} onClick={() => props.actions.onStart()}>
        {LABEL}
      </button>
      <p class="quiz-pin-count">{COUNT}</p>
      <p class="menu-status">{props.offline ? OFFLINE : ""}</p>
    </div>
  );
}

/** Gap in CSS pixels between the following page text and the section quiz pin. */
export const QUIZ_PIN_GAP_PX = 8;

/**
 * Places the section quiz pin in page coordinates below its block and below the block's next
 * sibling (the text that follows it), so the pin never sits over that text.
 */
export function placeQuizPin(card: HTMLElement, block: HTMLElement): void {
  const view = block.ownerDocument.defaultView;
  const below = block.nextElementSibling ?? block;
  const top = below.getBoundingClientRect().bottom + QUIZ_PIN_GAP_PX;
  const rect = block.getBoundingClientRect();
  card.style.position = "absolute";
  card.style.top = `${top + (view?.scrollY ?? 0)}px`;
  card.style.left = `${rect.left + (view?.scrollX ?? 0)}px`;
}

/**
 * Mounts the section quiz pin into the page's overlay shadow root; returns the mount container, or
 * null in focus mode, in exam mode (`blocked`) or with no new concepts.
 */
export function renderQuizPin(doc: Document, props: QuizPinProps, actions: QuizPinActions): HTMLElement | null {
  if (props.blocked || props.focus || props.newConceptCount <= 0) return null;
  const container = overlayMount(doc);
  render(<QuizPin {...props} actions={actions} />, container);
  return container;
}
