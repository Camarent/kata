/**
 * Block menu: the page overlay menu for a text block (bulk add and status), plus the
 * Delete / Ignore actions for a concept. Text comes from the approved strings.
 * Delete and Ignore ask for confirmation, then commit the change after a short window.
 */
import { h, type ComponentChild } from "preact";
import { askOverlayConfirm } from "../confirm";
import type { ReviewState } from "../../messages";
import { BLOCK_MENU_TEXT, PIN_TEXT, REVIEW_TEXT } from "../strings";
import { renderStateMenu } from "../stateMenu";
import { type Clock, deferCommit, type DeferredCommit } from "../undo";
import { createShadowHost } from "./shadowHost";

/** Id of the host element that carries the block menu's shadow root. */
const BLOCK_MENU_HOST_ID = "kata-block-menu-host";

/** Data state of an overlay list: ready shows the items; the others show one status line. */
export type OverlayState = "ready" | "empty" | "loading" | "error" | "offline";

/** Status line for a non-ready state, or null. Loading has no approved text, so it shows none. */
export function overlayStatus(state: OverlayState, texts: { empty: string; error: string }): string | null {
  switch (state) {
    case "empty":
      return texts.empty;
    case "error":
      return texts.error;
    case "offline":
      return PIN_TEXT.offline;
    default:
      return null;
  }
}

/** A button that runs onClick; disabled while the list is loading. */
export function menuButton(doc: Document, label: string, className: string, onClick: () => void, disabled = false): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.disabled = disabled;
  button.addEventListener("click", () => onClick());
  return button;
}

/** Icon paths of the overlay action buttons (24 px grid, stroked). */
export const ACTION_ICON_PATH = {
  addToList: "M4 6h16M4 12h8M4 18h8M17 12v8M13 16h8",
  delete: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
  ignore: "M3 3l18 18M10 6c6-1 10 6 10 6l-3 3M6 8c-2 2-3 4-3 4s3 6 9 6l3-1",
} as const;

/** An icon-only menuButton; `label` is its title and aria-label. */
export function iconButton(doc: Document, label: string, path: string, className: string, onClick: () => void): HTMLButtonElement {
  const button = menuButton(doc, "", `btn icon-button ${className}`, onClick);
  button.title = label;
  button.setAttribute("aria-label", label);
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const line = doc.createElementNS("http://www.w3.org/2000/svg", "path");
  line.setAttribute("d", path);
  svg.append(line);
  button.append(svg);
  return button;
}

/** Paragraph with the status line of a non-ready state; empty when the state has none. */
export function statusParagraph(doc: Document, text: string | null): HTMLElement {
  const p = doc.createElement("p");
  p.className = "menu-status";
  if (text !== null) p.textContent = text;
  return p;
}

const BLOCK_MIXED = BLOCK_MENU_TEXT.mixed;
const BLOCK_TITLE = BLOCK_MENU_TEXT.title;
const BLOCK_NOT_IN_TEXT = BLOCK_MENU_TEXT.notInText;
const EMPTY_CONCEPTS = REVIEW_TEXT.noConcepts;
const ERROR_CONCEPTS = REVIEW_TEXT.loadFailed;
const DELETE = REVIEW_TEXT.delete;
const IGNORE = REVIEW_TEXT.ignore;
const YES_DELETE = REVIEW_TEXT.yesDelete;
const YES_IGNORE = REVIEW_TEXT.yesIgnore;
const CANCEL = REVIEW_TEXT.cancel;
const DELETE_NOTE = REVIEW_TEXT.deleteNote;
const IGNORE_NOTE = REVIEW_TEXT.ignoreNote;

/** Class of the block menu body: the card content, then the bulk row, concept rows or the list picker. */
const BLOCK_MENU_BODY = "kata-block-body";

/** Block menu card as a Preact component: heading, note, state line. The bulk row is added by blockBulkRow. */
function BlockMenuCard({ state }: { state: OverlayState }): ComponentChild {
  return h(
    "div",
    { className: "kata-block-menu" },
    h(
      "div",
      { className: BLOCK_MENU_BODY },
      h("h2", null, BLOCK_TITLE),
      h("p", { className: "menu-note" }, BLOCK_NOT_IN_TEXT),
      h(
        "p",
        { className: "menu-status" },
        overlayStatus(state, { empty: EMPTY_CONCEPTS, error: ERROR_CONCEPTS }) ?? undefined,
      ),
    ),
  );
}

/** Builds the block menu card in its own open shadow root; the returned host holds that root. */
export function renderBlockMenu(doc: Document, state: OverlayState): HTMLElement {
  const overlay = createShadowHost(doc, BLOCK_MENU_HOST_ID);
  overlay.mount(h(BlockMenuCard, { state }));
  return overlay.host;
}

/** The state all items share, or null when they differ or there are none: the state the bulk row shows. */
export function sharedReviewState(states: readonly ReviewState[]): ReviewState | null {
  const [first] = states;
  return first !== undefined && states.every((state) => state === first) ? first : null;
}

/**
 * Bulk row of a block menu: one icon button per review state (New, Learning, Known), each with its name
 * as tooltip and aria-label. `current` is the pressed state (see sharedReviewState); `onBulk` gets the picked state.
 * `disabled` disables the buttons while the block's state is loading.
 */
export function blockBulkRow(
  doc: Document,
  current: ReviewState | null,
  onBulk: (state: ReviewState) => void,
  disabled = false,
): HTMLElement {
  const row = doc.createElement("div");
  row.className = "block-bulk";
  row.append(renderStateMenu(current, onBulk, "button", disabled));
  return row;
}

/** Shows the "Mixed" chip under the block menu's heading while `states` differ, and removes it otherwise. */
export function showMixedChip(body: HTMLElement, states: readonly ReviewState[]): void {
  body.querySelector(".mixed-chip")?.remove();
  if (states.length === 0 || sharedReviewState(states) !== null) return;
  const chip = body.ownerDocument.createElement("span");
  chip.className = "mixed-chip";
  chip.textContent = BLOCK_MIXED;
  body.querySelector("h2")?.after(chip);
}

/**
 * The body element of a block menu from renderBlockMenu, inside its shadow root. Concept rows and the
 * list picker are added here, so they take the overlay styles and replace the card content as a whole.
 */
export function blockMenuBody(menu: HTMLElement): HTMLElement {
  const body = menu.shadowRoot?.querySelector<HTMLElement>(`.${BLOCK_MENU_BODY}`);
  if (!body) throw new Error("block menu has no body: it was not built by renderBlockMenu");
  return body;
}

/** Concept actions: Delete and Ignore. Each asks for confirmation, then commits after the window. */
export type ConceptAction = "delete" | "ignore";

export interface ConceptActionOptions {
  /** Window in milliseconds before the change is committed. */
  windowMs: number;
  /** Timer source; tests inject a fake one. Defaults to the window clock. */
  clock?: Clock;
  /** Runs once the window has passed. */
  onCommit(action: ConceptAction): void;
  /** Draws the buttons as icons, named by title and aria-label. Default: text buttons. */
  icons?: boolean;
}

/**
 * Builds the Delete / Ignore buttons. Only one change is pending at a time. The block menu has no Undo
 * button: the pin's Undo is the one undo of the content script.
 * Stays plain DOM on purpose: it holds the pending state machine with askConfirm and is not one small function.
 */
export function renderConceptActions(doc: Document, options: ConceptActionOptions): HTMLElement {
  const box = doc.createElement("div");
  box.className = "concept-actions";
  const row = doc.createElement("div");
  row.className = "menu-list";
  box.append(row);

  let pending: DeferredCommit | null = null;

  const request = async (action: ConceptAction, message: string, confirmLabel: string): Promise<void> => {
    if (pending?.pending) return;
    const ok = await askOverlayConfirm(box, { message, confirmLabel, cancelLabel: CANCEL });
    if (!ok) return;
    pending = deferCommit(() => options.onCommit(action), options.windowMs, options.clock);
  };

  const button = (action: ConceptAction, label: string, onClick: () => void): HTMLButtonElement => {
    if (options.icons === true) {
      const name = action === "delete" ? "concept-delete" : "concept-ignore";
      return iconButton(doc, label, ACTION_ICON_PATH[action], name, onClick);
    }
    // One literal class per call: uiCss.test.ts reads the written classes from the source.
    return action === "delete"
      ? menuButton(doc, label, "btn concept-delete", onClick)
      : menuButton(doc, label, "btn concept-ignore", onClick);
  };

  row.append(
    button("delete", DELETE, () => void request("delete", DELETE_NOTE, YES_DELETE)),
    button("ignore", IGNORE, () => void request("ignore", IGNORE_NOTE, YES_IGNORE)),
  );
  return box;
}
