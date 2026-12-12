import { REVIEW_TEXT } from "./ui/strings";
import type { LastActionStore } from "./ui/undo";
import type { PanelMessage, PanelReply, ReviewState, RuntimeLike } from "./messages";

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

/** Places the menu under its block, in page coordinates. */
export function placeBelow(menu: HTMLElement, block: HTMLElement): void {
  const rect = block.getBoundingClientRect();
  const view = block.ownerDocument.defaultView;
  menu.style.position = "absolute";
  menu.style.top = `${rect.bottom + (view?.scrollY ?? 0)}px`;
  menu.style.left = `${rect.left + (view?.scrollX ?? 0)}px`;
}
