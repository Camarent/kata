/**
 * Section quiz pin: the inline offer on a page section ("Quiz this section" with its question
 * count), rendered as a Preact component inside the page's overlay shadow root. Hidden in focus
 * mode and when the section has no new concepts. Text comes from the approved strings.
 */
import { render, type JSX } from "preact";
import {
  INLINE_QUIZ_PIN_PENDING_COPY,
  QUIZ_RUN_TEXT,
  TEXT_INLINE_QUIZ_PIN,
} from "../strings";
import { overlayMount } from "./shadowHost";

const [LABEL, COUNT] = TEXT_INLINE_QUIZ_PIN;
const DISMISS = INLINE_QUIZ_PIN_PENDING_COPY.dismiss;
const OFFLINE = QUIZ_RUN_TEXT.offline;
/** Session storage prefix of the per-page dismissal record; the page URL follows it. */
const DISMISSED_PREFIX = "kata.quizPin.dismissed:";
/** Value stored under the dismissal key: the offer was closed on this page. */
const DISMISSED_VALUE = "1";
/** Fewest new concepts in a section that raise the pin; one new concept is too little to quiz. */
export const QUIZ_PIN_MIN_NEW_CONCEPTS = 2;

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
 * The one hide rule of the section quiz pin: true in exam mode (`blocked`), in focus mode, or with
 * fewer new concepts than QUIZ_PIN_MIN_NEW_CONCEPTS.
 */
function pinHidden(props: QuizPinProps): boolean {
  return (
    Boolean(props.blocked) ||
    props.focus ||
    props.newConceptCount < QUIZ_PIN_MIN_NEW_CONCEPTS
  );
}

/**
 * Section quiz pin card: "Quiz this section" with "Up to 5 questions", the offline notice with the
 * button disabled, and a visible "Dismiss" that closes the offer without answering. Renders nothing
 * when `pinHidden` holds.
 */
export function QuizPin(
  props: QuizPinProps & { actions: QuizPinActions; onDismiss: () => void },
): JSX.Element | null {
  if (pinHidden(props)) return null;
  return (
    <div class="kata-quiz-pin">
      <button
        type="button"
        class="btn"
        disabled={props.offline}
        onClick={() => props.actions.onStart()}
      >
        {LABEL}
      </button>
      <button type="button" class="btn" onClick={() => props.onDismiss()}>
        {DISMISS}
      </button>
      <p class="quiz-pin-count">{COUNT}</p>
      <p class="menu-status">{props.offline ? OFFLINE : ""}</p>
    </div>
  );
}

/** Dismissal record key of the page: a dismissed offer stays hidden for this page in this session. */
function dismissalKey(doc: Document): string {
  return `${DISMISSED_PREFIX}${doc.URL}`;
}

/**
 * True when the user dismissed this page's quiz offer earlier in the session. Storage that the page
 * blocks (access throws) counts as not dismissed, so the pin still renders and the overlay stays up.
 */
function isDismissed(doc: Document): boolean {
  try {
    return (
      doc.defaultView?.sessionStorage.getItem(dismissalKey(doc)) ===
      DISMISSED_VALUE
    );
  } catch {
    return false;
  }
}

/**
 * Writes the per-page dismissal record; without a window there is no session to keep it in. Blocked
 * storage is skipped: the offer then hides only for the current render, not for later ones.
 */
function recordDismissal(doc: Document): void {
  try {
    doc.defaultView?.sessionStorage.setItem(dismissalKey(doc), DISMISSED_VALUE);
  } catch {
    // Storage blocked by the page: nothing to record.
  }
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
 * null in focus mode, in exam mode (`blocked`), with no new concepts, or when the user dismissed
 * this page's offer earlier in the session. Dismiss empties the container and records the dismissal.
 */
export function renderQuizPin(
  doc: Document,
  props: QuizPinProps,
  actions: QuizPinActions,
): HTMLElement | null {
  if (pinHidden(props) || isDismissed(doc)) return null;
  const container = overlayMount(doc);
  const onDismiss = (): void => {
    recordDismissal(doc);
    render(null, container);
  };
  render(
    <QuizPin {...props} actions={actions} onDismiss={onDismiss} />,
    container,
  );
  return container;
}
