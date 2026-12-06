import type { HighlightResult } from "./highlight";
import type { NamedList } from "./coreClientTypes";
import type { PanelMessage, ReviewState, RuntimeLike } from "./messages";
import {
  type ConceptAction,
  menuButton,
  blockBulkRow,
  blockMenuBody,
  renderBlockMenu,
  renderConceptActions,
  sharedReviewState,
  type OverlayState,
} from "./ui/overlay/blockMenu";
import { type ListPickerActions, renderListPicker } from "./ui/overlay/listPicker";
import { overlayRoot } from "./ui/overlay/shadowHost";
import { BLOCK_MENU_TEXT } from "./ui/strings";
import type { LastActionStore } from "./ui/undo";
import { panelData, placeBelow, sendPanel, setConcepts } from "./overlayActions";

/** Undo window of the block menu's Delete / Ignore, in milliseconds before the change is sent. */
const CONCEPT_UNDO_WINDOW_MS = 3000;

/**
 * Block state of the block menu, from the block's scan result: a block with no concepts is empty.
 * Only ready and empty are reached: the background sends highlights only after a scan completed
 * without error (backgroundBackend.ts scanConcepts), so loading, error and offline never reach a block.
 */
function blockState(result: HighlightResult): OverlayState {
  return (result.concepts ?? []).length > 0 ? "ready" : "empty";
}

/**
 * Swaps the block menu body for the list picker. The lists load from the background; a pick adds the
 * block's concepts to that list and closes the menu. Cancel closes the menu; New list is not shown.
 */
function openListPicker(
  doc: Document,
  runtime: RuntimeLike,
  body: HTMLElement,
  conceptIds: number[],
  close: () => void,
): void {
  // No onNew: the New list button is hidden until list creation exists.
  const actions: ListPickerActions = {
    onPick: (listName) => {
      // A failed add shows the error state of the picker (the lists are not reloaded).
      panelData(runtime, { type: "panel:addToList", listName, conceptIds }).then(close, () => {
        body.replaceChildren(renderListPicker(doc, "error", [], actions));
      });
    },
    onCancel: close,
  };
  body.replaceChildren(renderListPicker(doc, "loading", [], actions));
  const listsOf = async (): Promise<string[]> => {
    const lists = (await panelData(runtime, { type: "panel:lists" })) as NamedList[];
    return lists.map((list) => list.name);
  };
  void listsOf().then(
    (names) => body.replaceChildren(renderListPicker(doc, names.length > 0 ? "ready" : "empty", names, actions)),
    () => body.replaceChildren(renderListPicker(doc, "error", [], actions)),
  );
}

/** The block menu: the bulk card, then one row per concept with its Delete / Ignore actions. */
function blockMenuCard(
  doc: Document,
  runtime: RuntimeLike,
  store: LastActionStore,
  result: HighlightResult,
  close: () => void,
): HTMLElement {
  const state = blockState(result);
  const menu = renderBlockMenu(doc, state);
  const body = blockMenuBody(menu);
  // The bulk row sets every linked concept of the block; it shows the state the concepts share, if any.
  const conceptIds = (result.concepts ?? []).flatMap((item) => (item.conceptId === null ? [] : [item.conceptId]));
  if (conceptIds.length > 0) {
    // A press sends the state to every concept, then redraws the row so the pressed button follows it.
    let bulk: HTMLElement | null = null;
    const showBulk = (current: ReviewState | null): void => {
      const next = blockBulkRow(
        doc,
        current,
        (picked) => {
          setConcepts(runtime, store, conceptIds, picked);
          showBulk(picked);
        },
        state === "loading",
      );
      if (bulk) bulk.replaceWith(next);
      else body.append(next);
      bulk = next;
    };
    const known = conceptIds.flatMap((conceptId) => {
      const state = store.stateOf(conceptId);
      return state === undefined ? [] : [state];
    });
    showBulk(sharedReviewState(known));
  }
  for (const item of result.concepts ?? []) {
    if (item.conceptId === null) continue;
    const conceptId = item.conceptId;
    const row = doc.createElement("div");
    row.className = "concept-row";
    const label = doc.createElement("p");
    label.className = "menu-note";
    label.textContent = item.label;
    const onCommit = (action: ConceptAction): void => {
      const message: PanelMessage =
        action === "ignore" ? { type: "panel:ignoreConcept", conceptId } : { type: "panel:deleteConcept", conceptId };
      sendPanel(runtime, message).catch(() => undefined);
    };
    row.append(label, renderConceptActions(doc, { windowMs: CONCEPT_UNDO_WINDOW_MS, onCommit }));
    body.append(row);
  }
  // "Add all to list" adds every concept of the block to one list, picked in the list picker.
  if (conceptIds.length > 0) {
    const addAll = menuButton(doc, BLOCK_MENU_TEXT.addAll, "btn block-add-list", () =>
      openListPicker(doc, runtime, body, conceptIds, close),
    );
    body.append(addAll);
  }
  return menu;
}

/**
 * Shows the block menu while the pointer or keyboard focus is on the block or on the menu.
 * Returns the detach that removes the listeners and any open menu.
 */
export function attachBlockMenu(
  doc: Document,
  runtime: RuntimeLike,
  store: LastActionStore,
  block: HTMLElement,
  result: HighlightResult,
): () => void {
  let menu: HTMLElement | null = null;
  const close = (): void => {
    menu?.remove();
    menu = null;
  };
  // Leaving the block or the menu closes it, unless the pointer or focus moves to the other one.
  const leave = (event: Event): void => {
    const next = (event as MouseEvent | FocusEvent).relatedTarget;
    if (next instanceof Node && (block.contains(next) || (menu?.contains(next) ?? false))) return;
    close();
  };
  const open = (): void => {
    if (menu !== null) return;
    menu = blockMenuCard(doc, runtime, store, result, close);
    menu.addEventListener("mouseleave", leave);
    menu.addEventListener("focusout", leave);
    placeBelow(menu, block);
    overlayRoot(doc).shadow.append(menu);
  };
  block.addEventListener("mouseenter", open);
  block.addEventListener("focusin", open);
  block.addEventListener("mouseleave", leave);
  block.addEventListener("focusout", leave);
  return () => {
    block.removeEventListener("mouseenter", open);
    block.removeEventListener("focusin", open);
    block.removeEventListener("mouseleave", leave);
    block.removeEventListener("focusout", leave);
    close();
  };
}
