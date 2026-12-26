import { CLASS_HL, highlightItem, type HighlightResult } from "./highlight";
import type { HlMenuOptions } from "./ui/overlay/hlMenu";
import { attachHlHover } from "./ui/overlay/hlMenu";
import { BLOCK_ATTR, MEMBER_ATTR } from "./scanner";
import type { RuntimeLike } from "./messages";
import type { ScanConceptItem } from "./coreClientTypes";
import { placeQuizPin, renderQuizPin } from "./ui/overlay/quizPin";
import type { PageState } from "./cardHost";
import { createLastActionStore, type LastActionStore } from "./ui/undo";
import { commitConceptAction, CONCEPT_UNDO_WINDOW_MS, sendPanel, setConcepts } from "./overlayActions";
import { attachBlockMenu, openListPicker } from "./overlayBlockMenu";

export { attachImageMenus } from "./overlayImageMenu";

/** The page overlays on highlighted words: one hover menu per `.hl` word span. */
export interface OverlayHost {
  /** Attaches a hover menu to every `.hl` word of `doc`, replacing the menus attached before. */
  attach(doc: Document, results: HighlightResult[]): void;
  /** Removes every hover menu attached so far. */
  clear(): void;
}

/** Menu options for one word: the concept actions go to the background as panel messages. */
function menuOptions(
  runtime: RuntimeLike,
  store: LastActionStore,
  topicId: number,
  item: ScanConceptItem,
): HlMenuOptions {
  const { conceptId } = item;
  // Kept out of the literal below: the menu takes only the calls it makes, so an extra call is no excess property.
  const client = {
    chooseConcept: (topic: number, word: string, conceptId: number) =>
      sendPanel(runtime, { type: "panel:chooseConcept", topicId: topic, word, conceptId }),
    reassignConcept: (topic: number, word: string, fromConceptId: number, toConceptId: number) =>
      sendPanel(runtime, { type: "panel:reassignConcept", topicId: topic, word, fromConceptId, toConceptId }),
    undoConceptMerge: (mergeId: number) => sendPanel(runtime, { type: "panel:undoConceptMerge", mergeId }),
  };
  return {
    // A word without a concept has nothing to add, delete or ignore.
    ...(conceptId === null
      ? {}
      : {
          onAddToList: (panel: HTMLElement, done: () => void) =>
            openListPicker(panel.ownerDocument, runtime, panel, [conceptId], done),
          conceptActions: {
            windowMs: CONCEPT_UNDO_WINDOW_MS,
            onCommit: (action: "delete" | "ignore") => commitConceptAction(runtime, conceptId, action),
          },
        }),
    topicId,
    word: item.word,
    item,
    offline: false,
    client,
    onState: (state) => {
      // A word without a concept has no mark to set.
      if (item.conceptId === null) return;
      setConcepts(runtime, store, [item.conceptId], state);
    },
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
    placeQuizPin(card, block);
    pin = card;
  };
  view?.addEventListener("scroll", update);
  update();
  return () => {
    view?.removeEventListener("scroll", update);
    hide();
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
      const seeds: { conceptId: number; state: ScanConceptItem["state"] }[] = [];
      for (const result of results) {
        for (const item of result.concepts ?? []) {
          if (item.conceptId !== null) seeds.push({ conceptId: item.conceptId, state: item.state });
        }
      }
      store.seedAll(seeds);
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
        // A word in a body paragraph has no group attribute: its member ids give the section's topic.
        const members = span.closest(`[${MEMBER_ATTR}]`)?.getAttribute(MEMBER_ATTR);
        const blockId = members?.split(/\s+/).find((id) => topics.has(id));
        const topicId = blockId === undefined ? undefined : topics.get(blockId);
        if (item === undefined || topicId === undefined) continue;
        detaches.push(attachHlHover(span, menuOptions(runtime, store, topicId, item)));
      }
    },
  };
}
