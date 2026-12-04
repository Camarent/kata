/**
 * Image pin and its menu: the page overlay for an image's concepts, rendered as Preact components
 * inside the page's overlay shadow root. Text comes from the approved strings.
 */
import { render, type JSX } from "preact";
import { IMAGE_PIN_MENU_TEXT, REVIEW_TEXT, TEXT_IMAGE_PIN_MENU } from "../strings";
import { type OverlayState, overlayStatus } from "./blockMenu";
import { overlayMount } from "./shadowHost";

const NOTE = IMAGE_PIN_MENU_TEXT.note;
const HEADER = IMAGE_PIN_MENU_TEXT.header;
const ERROR_IMAGE = IMAGE_PIN_MENU_TEXT.error;
/** Menu buttons by inventory index: every label except the note, the header and the error line. */
const BUTTON_INDEXES = [0, 1, 4, 5, 6, 7, 8, 9] as const;

/** Callbacks of the image menu: `onPick` gets the chosen label. */
export interface ImageMenuActions {
  onPick(label: string): void;
}

/** The image pin menu card: heading, note, one button per action, and the state line. */
export function ImageMenu({ state, actions }: { state: OverlayState; actions: ImageMenuActions }): JSX.Element {
  return (
    <div class="kata-image-pin-menu">
      <h2>{HEADER}</h2>
      <p class="menu-note">{NOTE}</p>
      <div class="menu-list">
        {BUTTON_INDEXES.map((index) => (
          <button
            type="button"
            class="btn"
            disabled={state === "loading"}
            onClick={() => actions.onPick(TEXT_IMAGE_PIN_MENU[index])}
          >
            {TEXT_IMAGE_PIN_MENU[index]}
          </button>
        ))}
      </div>
      <p class="menu-status">{overlayStatus(state, { empty: REVIEW_TEXT.noConcepts, error: ERROR_IMAGE }) ?? ""}</p>
    </div>
  );
}

/** Mounts the image pin menu into the page's overlay shadow root; returns the mount container. */
export function renderImageMenu(doc: Document, state: OverlayState, actions: ImageMenuActions): HTMLElement {
  const container = overlayMount(doc);
  render(<ImageMenu state={state} actions={actions} />, container);
  return container;
}

/** Callbacks of the image pin button: `onOpen` on hover or press, `onLeave` with the pointer's next target. */
export interface ImagePinActions {
  onOpen(): void;
  onLeave(next: EventTarget | null): void;
}

/** The image pin button shown over a page image while the pointer is on the image. */
export function ImagePin({ title, actions }: { title: string; actions: ImagePinActions }): JSX.Element {
  return (
    <button
      type="button"
      class="kata-image-pin"
      title={title}
      aria-label={title}
      onMouseEnter={() => actions.onOpen()}
      onClick={() => actions.onOpen()}
      onMouseLeave={(event) => actions.onLeave(event.relatedTarget)}
    />
  );
}

/** Mounts the image pin into the page's overlay shadow root; returns the mount container. */
export function renderImagePin(doc: Document, title: string, actions: ImagePinActions): HTMLElement {
  const container = overlayMount(doc);
  render(<ImagePin title={title} actions={actions} />, container);
  return container;
}
