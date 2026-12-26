import { REVIEW_TEXT } from "./ui/strings";
import type { LastActionStore } from "./ui/undo";
import type { PanelMessage, PanelReply, ReviewState, RuntimeLike } from "./messages";
import { QUIZ_PIN_GAP_PX } from "./ui/overlay/quizPin";
import { OVERLAY_HOST_ID } from "./ui/overlay/shadowHost";

/** Sends one panel message through the background; returns the reply data, throws the background's error when it failed. */
export async function panelData(runtime: RuntimeLike, message: PanelMessage): Promise<unknown> {
  const reply = (await runtime.sendMessage(message)) as PanelReply | undefined;
  if (reply?.ok !== true) throw new Error(reply?.ok === false ? reply.error : "no reply from background");
  return reply.data;
}

/** Sends one panel message through the background; throws the background's error when it failed. */
export async function sendPanel(runtime: RuntimeLike, message: PanelMessage): Promise<void> {
  await panelData(runtime, message);
}

/**
 * Sets the state of every concept in `conceptIds`, one panel message each, and records the change as the
 * last action. The previous state of each concept is the one the store holds, so every menu starts from
 * the same state. A failed send is dropped, as the other menu actions do.
 */
export function setConcepts(
  runtime: RuntimeLike,
  store: LastActionStore,
  conceptIds: readonly number[],
  state: ReviewState,
): void {
  const changes = conceptIds.flatMap((conceptId) => {
    const previous = store.stateOf(conceptId);
    return previous === undefined ? [] : [{ conceptId, previous }];
  });
  store.record({ label: REVIEW_TEXT[state], changes });
  for (const conceptId of conceptIds) {
    store.seed(conceptId, state);
    sendPanel(runtime, { type: "panel:setConcept", conceptId, state }).catch(() => undefined);
  }
}

/** Delay after confirm, in milliseconds, before a menu's Delete / Ignore is sent. */
export const CONCEPT_UNDO_WINDOW_MS = 3000;

/** Sends a confirmed Delete / Ignore of one concept. A failed send is dropped, as the other menu actions do. */
export function commitConceptAction(runtime: RuntimeLike, conceptId: number, action: "delete" | "ignore"): void {
  const message: PanelMessage =
    action === "ignore" ? { type: "panel:ignoreConcept", conceptId } : { type: "panel:deleteConcept", conceptId };
  sendPanel(runtime, message).catch(() => undefined);
}

/** Class of the section quiz pin card (quizPin.tsx). */
const QUIZ_PIN_CLASS = "kata-quiz-pin";

function intersects(a: DOMRect, b: DOMRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * The section quiz pins a menu can cover: those in the menu's own root, and those in the page's
 * overlay shadow root, where renderQuizPin mounts them while the menu host sits in the page body.
 */
function quizPinsNear(menu: HTMLElement): HTMLElement[] {
  const roots: ParentNode[] = [];
  const own = menu.getRootNode();
  if (own instanceof Document || own instanceof DocumentFragment) roots.push(own);
  const overlay = menu.ownerDocument.getElementById(OVERLAY_HOST_ID)?.shadowRoot;
  if (overlay && overlay !== own) roots.push(overlay);
  return roots.flatMap((root) => [...root.querySelectorAll<HTMLElement>(`.${QUIZ_PIN_CLASS}`)]);
}

/**
 * Sets the menu's page-coordinate left so the menu starts at the anchor's viewport left, pulled
 * left when it would run past the window's right edge, and never past the window's left edge.
 * The menu is measured at left 0 first: an absolute box near the right edge shrinks to fit.
 */
export function setMenuLeft(menu: HTMLElement, anchorLeft: number, win: Window | null): void {
  menu.style.left = "0px";
  const menuWidth = menu.getBoundingClientRect().width;
  const windowWidth = win?.innerWidth ?? menu.ownerDocument.documentElement.clientWidth;
  const viewportLeft = Math.max(0, Math.min(anchorLeft, windowWidth - menuWidth));
  menu.style.left = `${viewportLeft + (win?.scrollX ?? 0)}px`;
}

/**
 * Places the menu under its block, in page coordinates. When the menu would cover a section quiz
 * pin in the same overlay root, the menu moves below that pin; the pin stays where it is.
 */
export function placeBelow(menu: HTMLElement, block: HTMLElement): void {
  const rect = block.getBoundingClientRect();
  const view = block.ownerDocument.defaultView;
  const scrollY = view?.scrollY ?? 0;
  menu.style.position = "absolute";
  menu.style.top = `${rect.bottom + scrollY}px`;
  setMenuLeft(menu, rect.left, view);
  const menuRect = menu.getBoundingClientRect();
  for (const pin of quizPinsNear(menu)) {
    const pinRect = pin.getBoundingClientRect();
    if (intersects(menuRect, pinRect)) {
      menu.style.top = `${pinRect.bottom + QUIZ_PIN_GAP_PX + scrollY}px`;
      return;
    }
  }
}
