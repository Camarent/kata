import { CLASS_HL, type HighlightResult } from "./highlight";
import { claimMenuSlot, releaseMenuSlot } from "./ui/overlay/menuSlot";
import type { NamedList } from "./coreClientTypes";
import type { PanelReply, ReviewState, RuntimeLike } from "./messages";
import {
  ACTION_ICON_PATH,
  type ConceptAction,
  iconButton,
  blockBulkRow,
  blockMenuBody,
  renderBlockMenu,
  renderConceptActions,
  sharedReviewState,
  showMixedChip,
  type OverlayState,
} from "./ui/overlay/blockMenu";
import {
  type ListNameError,
  type ListPickerActions,
  type PickerList,
  renderListName,
  renderListPicker,
} from "./ui/overlay/listPicker";
import { overlayRoot } from "./ui/overlay/shadowHost";
import { BLOCK_MENU_TEXT, REVIEW_TEXT } from "./ui/strings";
import type { LastActionStore } from "./ui/undo";
import { commitConceptAction, CONCEPT_UNDO_WINDOW_MS, panelData, placeBelow, setConcepts } from "./overlayActions";

/**
 * Block state of the block menu, from the block's scan result: a block with no concepts is empty.
 * Only ready and empty are reached: the background sends highlights only after a scan completed
 * without error (backgroundBackend.ts scanConcepts), so loading, error and offline never reach a block.
 */
function blockState(result: HighlightResult): OverlayState {
  return (result.concepts ?? []).length > 0 ? "ready" : "empty";
}

/**
 * Swaps the content of `body` (a menu) for the list picker. The lists load from the background; a pick
 * adds `conceptIds` to that list and calls `close`. Cancel calls `close`. New list opens the name form.
 */
export function openListPicker(
  doc: Document,
  runtime: RuntimeLike,
  body: HTMLElement,
  conceptIds: number[],
  close: () => void,
): void {
  const actions: ListPickerActions = {
    onPick: (listName) => {
      // A failed add shows the error state of the picker (the lists are not reloaded).
      panelData(runtime, { type: "panel:addToList", listName, conceptIds }).then(close, () => {
        body.replaceChildren(renderListPicker(doc, "error", [], actions));
      });
    },
    onNew: () => openListName(doc, runtime, body, () => openListPicker(doc, runtime, body, conceptIds, close)),
    onCancel: close,
  };
  body.replaceChildren(renderListPicker(doc, "loading", [], actions));
  const listsOf = async (): Promise<PickerList[]> => {
    const lists = (await panelData(runtime, { type: "panel:lists" })) as NamedList[];
    return lists.map((list) => ({ name: list.name, count: list.item_count }));
  };
  void listsOf().then(
    (names) => body.replaceChildren(renderListPicker(doc, names.length > 0 ? "ready" : "empty", names, actions)),
    () => body.replaceChildren(renderListPicker(doc, "error", [], actions)),
  );
}

/** Swaps `body` for the new list form. `back` returns to the picker, after a save and on Cancel. */
function openListName(doc: Document, runtime: RuntimeLike, body: HTMLElement, back: () => void): void {
  let saving = false; // A second Save while the first runs would be refused as a duplicate.
  const show = (error: ListNameError): void => {
    const save = async (name: string): Promise<void> => {
      if (saving) return;
      saving = true;
      const reply = (await runtime.sendMessage({ type: "panel:createList", name }).catch(() => undefined)) as
        | PanelReply
        | undefined;
      saving = false;
      if (reply?.ok === true) back();
      else show(reply?.status === 409 ? "duplicate" : "save");
    };
    body.replaceChildren(renderListName(doc, error, { onSave: (name) => void save(name), onCancel: back }));
  };
  show(null);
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
  const concepts = (result.concepts ?? []).flatMap((item) =>
    item.conceptId === null ? [] : [{ ...item, conceptId: item.conceptId }],
  );
  if (concepts.length === 0) return menu;
  const conceptIds = concepts.map((concept) => concept.conceptId);
  const rows = concepts.map((concept) => {
    const { conceptId } = concept;
    const row = doc.createElement("div");
    row.className = "concept-row";
    const label = doc.createElement("p");
    label.className = "menu-note";
    label.textContent = concept.label;
    const dot = doc.createElement("span");
    dot.className = "status-dot";
    dot.setAttribute("role", "img");
    label.append(dot);
    const onCommit = (action: ConceptAction): void => commitConceptAction(runtime, conceptId, action);
    row.append(label, renderConceptActions(doc, { windowMs: CONCEPT_UNDO_WINDOW_MS, onCommit }));
    return { row, dot, concept };
  });
  // "Add all to list" adds every concept of the block to one list, picked in the list picker.
  const addAll = iconButton(doc, BLOCK_MENU_TEXT.addAll, ACTION_ICON_PATH.addToList, "block-add-list", () =>
    openListPicker(doc, runtime, body, conceptIds, close),
  );
  // The bulk row sets every linked concept of the block. A press sends the state to every concept, then
  // redraws the row, the dots and the "Mixed" chip so they follow it.
  let bulk: HTMLElement | null = null;
  const showStates = (): void => {
    const states = rows.map(({ dot, concept }) => {
      const current: ReviewState = store.stateOf(concept.conceptId) ?? concept.state;
      dot.dataset["state"] = current;
      dot.title = REVIEW_TEXT[current];
      dot.setAttribute("aria-label", REVIEW_TEXT[current]);
      return current;
    });
    showMixedChip(body, states);
    const next = blockBulkRow(
      doc,
      sharedReviewState(states),
      (picked) => {
        setConcepts(runtime, store, conceptIds, picked);
        showStates();
      },
      state === "loading",
    );
    next.append(addAll);
    if (bulk) bulk.replaceWith(next);
    else body.append(next);
    bulk = next;
  };
  showStates();
  body.append(...rows.map(({ row }) => row));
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
    releaseMenuSlot(doc, close);
  };
  // Leaving the block or the menu closes it, unless the pointer or focus moves to the other one.
  // The page sees a pointer on the menu as on the overlay host (relatedTarget), so the host counts as the menu.
  const isInside = (next: Node): boolean =>
    block.contains(next) || (menu?.contains(next) ?? false) || next === overlayRoot(doc).host;
  const leave = (event: Event): void => {
    const next = (event as MouseEvent | FocusEvent).relatedTarget;
    if (next instanceof Node && isInside(next)) return;
    close();
  };
  const open = (): void => {
    if (menu !== null) return;
    claimMenuSlot(doc, close);
    menu = blockMenuCard(doc, runtime, store, result, close);
    menu.addEventListener("mouseleave", leave);
    menu.addEventListener("focusout", leave);
    // Mounted first: placeBelow looks for the quiz pin in the menu's overlay root.
    overlayRoot(doc).shadow.append(menu);
    placeBelow(menu, block);
  };
  // A marked word in the block belongs to its word menu: the block menu opens only on the rest of the block.
  const onPointerOver = (event: Event): void => {
    const hl = event.target instanceof Element ? event.target.closest(`.${CLASS_HL}`) : null;
    if (hl !== null && block.contains(hl)) return;
    open();
  };
  block.addEventListener("mouseover", onPointerOver);
  block.addEventListener("focusin", open);
  block.addEventListener("mouseleave", leave);
  block.addEventListener("focusout", leave);
  return () => {
    block.removeEventListener("mouseover", onPointerOver);
    block.removeEventListener("focusin", open);
    block.removeEventListener("mouseleave", leave);
    block.removeEventListener("focusout", leave);
    close();
  };
}
