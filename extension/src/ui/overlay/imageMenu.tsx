/**
 * Image pin and its menu: the page overlay for an image's concepts, rendered as Preact components
 * inside the page's overlay shadow root. Text comes from the approved strings.
 */
import { render, type JSX } from "preact";
import type { ReviewState } from "../../messages";
import { IMAGE_PIN_MENU_TEXT, IMAGE_PIN_PENDING_COPY } from "../strings";
import {
  ACTION_ICON_PATH,
  blockBulkRow,
  iconButton,
  type OverlayState,
  overlayStatus,
  sharedReviewState,
} from "./blockMenu";
import { renderStateMenu } from "../stateMenu";
import { overlayMount } from "./shadowHost";

const NOTE = IMAGE_PIN_MENU_TEXT.note;
const HEADER = IMAGE_PIN_MENU_TEXT.header;
const ERROR_IMAGE = IMAGE_PIN_MENU_TEXT.error;

/** One concept of the image: its label and its review state, shown as one row with its state buttons. */
export interface ImageConcept {
  readonly conceptId: number;
  readonly label: string;
  readonly state: ReviewState;
}

/**
 * Callbacks of the image menu: `onBulk` sets every concept of the image's block, `onConcept` one concept,
 * `onAddAll` adds them all to a list.
 */
export interface ImageMenuActions {
  onBulk(state: ReviewState): void;
  onConcept(conceptId: number, state: ReviewState): void;
  onAddAll(): void;
}

/** The image pin menu card: heading, note, and the state line. The state rows are added by renderImageMenu. */
function ImageMenu({ state }: { state: OverlayState }): JSX.Element {
  return (
    <div class="kata-image-pin-menu">
      <h2>{HEADER}</h2>
      <p class="menu-note">{NOTE}</p>
      <p class="menu-status">
        {overlayStatus(state, {
          empty: IMAGE_PIN_PENDING_COPY.notRead,
          error: ERROR_IMAGE,
        }) ?? ""}
      </p>
    </div>
  );
}

/**
 * Mounts the image pin menu into the page's overlay shadow root; returns the mount container. With concepts,
 * the menu adds the "All in this image" bulk row above the heading and one row per concept below it, each
 * with the New, Learning, Known icon buttons.
 * An image without concepts is one block with no rows: only the state line shows.
 */
export function renderImageMenu(
  doc: Document,
  state: OverlayState,
  concepts: readonly ImageConcept[],
  actions: ImageMenuActions,
): HTMLElement {
  const container = overlayMount(doc);
  render(<ImageMenu state={state} />, container);
  const card = container.firstElementChild;
  if (!(card instanceof HTMLElement) || concepts.length === 0) return container;
  const loading = state === "loading";
  const bulk = blockBulkRow(
    doc,
    sharedReviewState(concepts.map((concept) => concept.state)),
    (next) => actions.onBulk(next),
    loading,
  );
  const all = doc.createElement("span");
  all.className = "all-in-image";
  all.textContent = IMAGE_PIN_PENDING_COPY.allInImage;
  bulk.prepend(all);
  bulk.append(
    iconButton(doc, IMAGE_PIN_MENU_TEXT.addAll, ACTION_ICON_PATH.addToList, "block-add-list", () => actions.onAddAll()),
  );
  // With concepts, the heading names the list under the bulk row, not the whole card.
  const heading = card.querySelector("h2");
  card.append(bulk, ...(heading === null ? [] : [heading]));
  for (const concept of concepts) {
    const row = doc.createElement("div");
    row.className = "concept-row";
    const label = doc.createElement("p");
    label.className = "menu-note";
    label.textContent = concept.label;
    row.append(
      label,
      renderStateMenu(concept.state, (next) => actions.onConcept(concept.conceptId, next), "button", loading),
    );
    card.append(row);
  }
  return container;
}

/** Callbacks of the image pin button: `onOpen` on hover or press, `onLeave` with the pointer's next target. */
interface ImagePinActions {
  onOpen(): void;
  onLeave(next: EventTarget | null): void;
}

/** The image pin button shown over a page image while the pointer is on the image. */
function ImagePin({ title, actions }: { title: string; actions: ImagePinActions }): JSX.Element {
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
