import { CLASS_HL, highlightItem, type HighlightResult } from "./highlight";
import type { HlMenuOptions } from "./ui/overlay/hlMenu";
import { attachHlHover } from "./ui/overlay/hlMenu";
import { BLOCK_ATTR } from "./scanner";
import type { PanelMessage, PanelReply, RuntimeLike } from "./messages";
import type { NamedList, ScanConceptItem } from "./coreClientTypes";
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
import { type ImageMenuActions, renderImageMenu, renderImagePin, type ImageConcept } from "./ui/overlay/imageMenu";
import type { ReviewState } from "./messages";
import { renderQuizPin } from "./ui/overlay/quizPin";
import { overlayRoot } from "./ui/overlay/shadowHost";
import type { PageState } from "./cardHost";
import { type ListPickerActions, renderListPicker } from "./ui/overlay/listPicker";
import { BLOCK_MENU_TEXT, IMAGE_PIN_MENU_TEXT, REVIEW_TEXT } from "./ui/strings";
import { createLastActionStore, type LastActionStore } from "./ui/undo";

/** Undo window of the block menu's Delete / Ignore, in milliseconds before the change is sent. */
const CONCEPT_UNDO_WINDOW_MS = 3000;

/** The page overlays on highlighted words: one hover menu per `.hl` word span. */
export interface OverlayHost {
  /** Attaches a hover menu to every `.hl` word of `doc`, replacing the menus attached before. */
  attach(doc: Document, results: HighlightResult[]): void;
  /** Removes every hover menu attached so far. */
  clear(): void;
}

/** Sends one panel message through the background; returns the reply data, throws the background's error when it failed. */
async function panelData(runtime: RuntimeLike, message: PanelMessage): Promise<unknown> {
  const reply = (await runtime.sendMessage(message)) as PanelReply | undefined;
  if (reply?.ok !== true) throw new Error(reply?.ok === false ? reply.error : "no reply from background");
  return reply.data;
}

/** Sends one panel message through the background; throws the background's error when it failed. */
async function sendPanel(runtime: RuntimeLike, message: PanelMessage): Promise<void> {
  await panelData(runtime, message);
}

/** Menu options for one word: the concept actions go to the background as panel messages. */
function menuOptions(
  runtime: RuntimeLike,
  store: LastActionStore,
  topicId: number,
  item: ScanConceptItem,
): HlMenuOptions {
  return {
    topicId,
    word: item.word,
    item,
    offline: false,
    client: {
      chooseConcept: (topic, word, conceptId) =>
        sendPanel(runtime, { type: "panel:chooseConcept", topicId: topic, word, conceptId }),
      reassignConcept: (topic, word, fromConceptId, toConceptId) =>
        sendPanel(runtime, { type: "panel:reassignConcept", topicId: topic, word, fromConceptId, toConceptId }),
    },
    onState: (state) => {
      // A word without a concept has no mark to set.
      if (item.conceptId === null) return;
      setConcepts(runtime, store, [item.conceptId], state);
    },
  };
}

/**
 * Block state of the block menu, from the block's scan result: a block with no concepts is empty.
 * Only ready and empty are reached: the background sends highlights only after a scan completed
 * without error (backgroundBackend.ts scanConcepts), so loading, error and offline never reach a block.
 */
function blockState(result: HighlightResult): OverlayState {
  return (result.concepts ?? []).length > 0 ? "ready" : "empty";
}

/**
 * Sets the state of every concept in `conceptIds`, one panel message each, and records the change as the
 * last action. The previous state of each concept is the one the store holds, so every menu starts from
 * the same state. A failed send is dropped, as the other menu actions do.
 */
function setConcepts(runtime: RuntimeLike, store: LastActionStore, conceptIds: readonly number[], state: ReviewState): void {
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

/** Places the menu under its block, in page coordinates. */
function placeBelow(menu: HTMLElement, block: HTMLElement): void {
  const rect = block.getBoundingClientRect();
  const view = block.ownerDocument.defaultView;
  menu.style.position = "absolute";
  menu.style.top = `${rect.bottom + (view?.scrollY ?? 0)}px`;
  menu.style.left = `${rect.left + (view?.scrollX ?? 0)}px`;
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
function attachBlockMenu(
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

/**
 * Section quiz pin: "Quiz this section" under the block while the section's end is in view (the page
 * is scrolled to it) and the block has new concepts. Focus mode and the core state come from the
 * cards (`pageState`); focus mode hides the pin. Its action asks the background for the mini quiz
 * (`panel:miniQuiz`, core `GET /quiz/mini`). Returns the detach that removes the listener and the pin.
 */
function attachQuizPin(
  doc: Document,
  runtime: RuntimeLike,
  block: HTMLElement,
  result: HighlightResult,
  pageState: () => PageState,
  quizPinAllowed: () => boolean,
): () => void {
  const view = block.ownerDocument.defaultView;
  const newConceptCount = (result.concepts ?? []).filter((item) => item.state === "new").length;
  let pin: HTMLElement | null = null;
  const hide = (): void => {
    pin?.remove();
    pin = null;
  };
  // Re-renders on each scroll, so a focus or core state change shows up at the next scroll.
  const update = (): void => {
    hide();
    const bottom = block.getBoundingClientRect().bottom;
    const inView = view !== null && bottom >= 0 && bottom <= view.innerHeight;
    if (!inView) return;
    const { focusOn, offline } = pageState();
    const blocked = !quizPinAllowed();
    const card = renderQuizPin(doc, { newConceptCount, focus: focusOn, offline, blocked }, {
      onStart: () => {
        sendPanel(runtime, { type: "panel:miniQuiz" }).catch(() => undefined);
      },
    });
    if (card === null) return;
    card.style.position = "absolute";
    placeBelow(card, block);
    pin = card;
  };
  view?.addEventListener("scroll", update);
  update();
  return () => {
    view?.removeEventListener("scroll", update);
    hide();
  };
}

/**
 * Image pin: a small pin button shown over a page image while the pointer is on the image; hovering
 * the pin (or pressing it) opens the image menu under the image. Image concepts need a vision model (D33), so the menu shows
 * its empty state. Its bulk and concept buttons send `panel:setConcept` through setConcepts; with no concepts, they send nothing.
 */
function attachImageMenu(
  doc: Document,
  runtime: RuntimeLike,
  store: LastActionStore,
  img: HTMLImageElement,
): () => void {
  let pin: HTMLElement | null = null;
  let menu: HTMLElement | null = null;
  const hidePin = (): void => {
    pin?.remove();
    pin = null;
  };
  const closeMenu = (): void => {
    menu?.remove();
    menu = null;
  };
  const openMenu = (): void => {
    hidePin();
    if (menu !== null) return;
    // Image concepts need a vision model (D33): no image has concepts yet, so the menu shows its empty state.
    const concepts: ImageConcept[] = [];
    const actions: ImageMenuActions = {
      onBulk: (state) => setConcepts(runtime, store, concepts.map((concept) => concept.conceptId), state),
      onConcept: (conceptId, state) => {
        // Only a concept the menu lists is set.
        if (concepts.some((listed) => listed.conceptId === conceptId)) setConcepts(runtime, store, [conceptId], state);
      },
    };
    menu = renderImageMenu(doc, "empty", concepts, actions);
    // Leaving the menu closes it, unless the pointer moves back onto the image.
    menu.addEventListener("mouseleave", (event) => {
      const next = (event as MouseEvent).relatedTarget;
      if (next instanceof Node && img.contains(next)) return;
      closeMenu();
    });
    placeBelow(menu, img);
  };
  const showPin = (): void => {
    if (pin !== null || menu !== null) return;
    const container = renderImagePin(doc, IMAGE_PIN_MENU_TEXT.header, {
      onOpen: openMenu,
      onLeave: (next) => {
        if (!(next instanceof Node && img.contains(next))) hidePin();
      },
    });
    const rect = img.getBoundingClientRect();
    const view = doc.defaultView;
    container.style.position = "absolute";
    // Top-right corner of the image: a pointer entering from the top-left does not cross the pin.
    container.style.top = `${rect.top + (view?.scrollY ?? 0)}px`;
    container.style.left = `${rect.right + (view?.scrollX ?? 0)}px`;
    container.style.transform = "translateX(-100%)";
    pin = container;
  };
  const leaveImage = (event: Event): void => {
    const next = (event as MouseEvent).relatedTarget;
    if (!(next instanceof Node && pin?.contains(next))) hidePin();
  };
  img.addEventListener("mouseenter", showPin);
  img.addEventListener("mouseleave", leaveImage);
  return () => {
    img.removeEventListener("mouseenter", showPin);
    img.removeEventListener("mouseleave", leaveImage);
    hidePin();
    closeMenu();
  };
}

/**
 * Attaches the image menu to every `img` of `doc`, the ones present now and the ones added later
 * (lazy load, single-page apps); returns the detach that removes them all. Called once per page by
 * the content script.
 */
export function attachImageMenus(
  doc: Document,
  runtime: RuntimeLike,
  store: LastActionStore = createLastActionStore(),
): () => void {
  const detaches = new Map<HTMLImageElement, () => void>();
  const attachTo = (img: HTMLImageElement): void => {
    if (!detaches.has(img)) detaches.set(img, attachImageMenu(doc, runtime, store, img));
  };
  const attachWithin = (root: Element): void => {
    if (root instanceof HTMLImageElement) attachTo(root);
    for (const img of Array.from(root.querySelectorAll("img"))) attachTo(img);
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        if (node instanceof Element) attachWithin(node);
      }
    }
  });
  attachWithin(doc.documentElement);
  observer.observe(doc.documentElement, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    for (const detach of detaches.values()) detach();
    detaches.clear();
  };
}

/** Page state before the cards exist: focus mode off, core reachable. */
function idlePageState(): PageState {
  return { focusOn: false, offline: false };
}

/**
 * Creates the overlay host of one page; `runtime` carries the menu actions to the background and
 * `pageState` gives the focus mode and core state the section quiz pin needs (from the cards).
 * `quizPinAllowed` is false while exam mode is on: the section quiz pin is then not drawn.
 * `store` keeps the page's concept states and each menu state change as the last action, for the pin's Undo.
 */
export function createOverlayHost(
  runtime: RuntimeLike,
  pageState: () => PageState = idlePageState,
  quizPinAllowed: () => boolean = () => true,
  store: LastActionStore = createLastActionStore(),
): OverlayHost {
  let detaches: (() => void)[] = [];
  const clear = (): void => {
    for (const detach of detaches) detach();
    detaches = [];
  };
  return {
    clear,
    attach(doc, results) {
      clear();
      // The scan is the page's state at attach time: every concept it lists starts from its scanned state.
      for (const result of results) {
        for (const item of result.concepts ?? []) {
          if (item.conceptId !== null) store.seed(item.conceptId, item.state);
        }
      }
      const topics = new Map<string, number>();
      for (const result of results) {
        if (result.topic !== null) topics.set(result.blockId, result.topic.id);
      }
      const blocks = new Map<string, HTMLElement>();
      for (const block of Array.from(doc.querySelectorAll<HTMLElement>(`[${BLOCK_ATTR}]`))) {
        const attr = block.getAttribute(BLOCK_ATTR);
        if (attr === null) continue;
        for (const id of attr.split(/\s+/)) {
          if (id) blocks.set(id, block);
        }
      }
      for (const result of results) {
        const block = blocks.get(result.blockId);
        if (block !== undefined) {
          detaches.push(attachBlockMenu(doc, runtime, store, block, result));
          detaches.push(attachQuizPin(doc, runtime, block, result, pageState, quizPinAllowed));
        }
      }
      for (const span of Array.from(doc.querySelectorAll<HTMLElement>(`.${CLASS_HL}`))) {
        const item = highlightItem(span);
        const attr = span.closest(`[${BLOCK_ATTR}]`)?.getAttribute(BLOCK_ATTR);
        const blockId = attr?.split(/\s+/).find((id) => topics.has(id));
        const topicId = blockId === undefined ? undefined : topics.get(blockId);
        if (item === undefined || topicId === undefined) continue;
        detaches.push(attachHlHover(span, menuOptions(runtime, store, topicId, item)));
      }
    },
  };
}
