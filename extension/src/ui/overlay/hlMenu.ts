import { h, type ComponentChild } from "preact";
import { useState } from "preact/hooks";
import type { CoreClient } from "../../coreClient";
import type { ScanConceptItem } from "../../coreClientTypes";
import type { ReviewState } from "../../messages";
import { setMenuLeft } from "../../overlayActions";
import { ConceptTooltip } from "../conceptTooltip";
import { createPopover } from "../popover";
import { claimMenuSlot, releaseMenuSlot } from "./menuSlot";
import { renderStateMenu } from "../stateMenu";
import { HL_HOVER_MENU_TEXT, REVIEW_TEXT } from "../strings";
import { userMessage } from "../userMessage";
import { ACTION_ICON_PATH, type ConceptActionOptions, iconButton, renderConceptActions } from "./blockMenu";
import { createShadowHost } from "./shadowHost";
import { renderWhichOne } from "./whichOne";
import { overlayRoot } from "./shadowHost";

/** Id of the host element that carries the concept menu's shadow root. */
const HL_MENU_HOST_ID = "kata-hl-menu-host";

/** Vertical gap in px between the bottom of the marked word and the top of its hover menu. */
const HL_MENU_GAP_PX = 6;

/** Props of the concept menu body: the chip, state menu and action buttons are DOM elements. */
interface HlMenuBodyProps {
  item: ScanConceptItem;
  offline: boolean;
  chip: HTMLElement;
  stateMenu: HTMLElement;
  /** The add-to-list button and the Delete / Ignore buttons; a null one is left out. */
  addToList: HTMLElement | null;
  conceptActions: HTMLElement | null;
  /** Opens the "Which one?" list; absent when the word has no candidate meaning. */
  onNotThisMeaning?: (() => void) | undefined;
  /** Undoes one earlier merge of this word; rejects when the core refuses it. */
  onUndoMerge: (mergeId: number) => Promise<void>;
}

/** A span that holds an element which keeps its own DOM and events. */
function slot(element: HTMLElement | null): ComponentChild {
  if (element === null) return null;
  return h("span", { className: "slot", ref: (node: HTMLElement | null) => node?.replaceChildren(element) });
}

/** Concept menu body as a Preact component: concept name and state chip, definition, also-known-as line, review row. */
function HlMenuBody(props: HlMenuBodyProps): ComponentChild {
  const { item, offline, onNotThisMeaning } = props;
  // Labels the user undid in this menu. Read against item.alsoKnownAs, so a new item shows its own labels.
  const [undone, setUndone] = useState<number[]>([]);
  const [undoNote, setUndoNote] = useState("");
  const merges = (item.alsoKnownAs ?? []).filter((merge) => !undone.includes(merge.mergeId));
  const undo = (mergeId: number): void => {
    setUndoNote("");
    new Promise<void>((resolve) => resolve(props.onUndoMerge(mergeId))).then(
      () => setUndone((ids) => [...ids, mergeId]),
      (err: unknown) => setUndoNote(userMessage(err)),
    );
  };
  return h(
    "div",
    { className: "hl-hover-menu" },
    h("div", { className: "concept-line" }, h("h2", { className: "concept" }, item.label), slot(props.chip)),
    h(ConceptTooltip, { explanation: item.definition, sources: item.sources ?? [] }),
    merges.length > 0 &&
      h(
        "p",
        { className: "note", "data-role": "also-known-as" },
        HL_HOVER_MENU_TEXT.alsoKnownAs,
        merges.map((merge) =>
          h(
            "span",
            { key: merge.mergeId },
            " ",
            merge.label,
            " ",
            h(
              "button",
              { type: "button", "data-role": "also-known-undo", onClick: () => undo(merge.mergeId) },
              HL_HOVER_MENU_TEXT.undoMerge,
            ),
          ),
        ),
        h("span", { className: "note" }, undoNote),
      ),
    h(
      "div",
      { className: "review-row" },
      slot(props.stateMenu),
      slot(props.addToList),
      // The icon button is drawn only with a definition; its name is in title and aria-label.
      onNotThisMeaning !== undefined &&
        item.definition !== "" &&
        h(
          "button",
          {
            type: "button",
            className: "not-this-meaning",
            title: HL_HOVER_MENU_TEXT.notThisMeaning,
            "aria-label": HL_HOVER_MENU_TEXT.notThisMeaning,
            onClick: () => onNotThisMeaning(),
          },
          h(
            "svg",
            {
              class: "not-this-meaning-icon",
              viewBox: "0 0 24 24",
              "aria-hidden": "true",
              focusable: "false",
            },
            h("path", { d: "M6 8h12l-3-3M18 16H6l3 3" }),
          ),
        ),
      slot(props.conceptActions),
    ),
    offline && h("p", { className: "offline" }, HL_HOVER_MENU_TEXT.offline),
    onNotThisMeaning === undefined && h("p", { className: "no-meaning" }, HL_HOVER_MENU_TEXT.noMeaning),
  );
}

export interface HlMenuOptions {
  topicId: number;
  /** The word as written on the page. */
  word: string;
  item: ScanConceptItem;
  offline: boolean;
  client: Pick<CoreClient, "chooseConcept" | "reassignConcept" | "undoConceptMerge">;
  /** Sets the concept state chosen with the New / Learning / Known buttons. */
  onState: (state: ReviewState) => void | Promise<void>;
  /** Fills `panel` with the list picker; `done` brings the menu back. No button when absent. */
  onAddToList?: (panel: HTMLElement, done: () => void) => void;
  /** Delete / Ignore of the concept, each confirmed first. No buttons when absent. */
  conceptActions?: Omit<ConceptActionOptions, "icons">;
}

/**
 * Concept menu body: concept name with its state chip, definition line, and the review row: New /
 * Learning / Known, add to list, "Not this meaning", delete and ignore. `showPanel` swaps the body to
 * another panel (the "Which one?" list or the list picker).
 */
export function renderHlMenu(opts: HlMenuOptions, showPanel: (content: HTMLElement) => void): HTMLElement {
  const { item } = opts;
  let current = item.conceptId;
  const onNotThisMeaning =
    item.candidates.length === 0
      ? undefined
      : (): void => {
          showPanel(
            renderWhichOne({
              topicId: opts.topicId,
              word: opts.word,
              candidates: item.candidates,
              offline: opts.offline,
              client: opts.client,
              onPick: async (candidate) => {
                // Move this highlight only when it has a concept now and the pick is another one.
                if (current === null || current === candidate.conceptId) return;
                await opts.client.reassignConcept(opts.topicId, opts.word, current, candidate.conceptId);
                // A later pick in the same menu moves from this concept, not the original one.
                current = candidate.conceptId;
              },
            }),
          );
        };
  const overlay = createShadowHost(document, HL_MENU_HOST_ID);
  const chip = document.createElement("span");
  chip.className = "state-chip";
  const showState = (state: ReviewState): void => {
    chip.dataset["state"] = state;
    chip.textContent = REVIEW_TEXT[state];
  };
  showState(item.state);
  // The chip follows a choice once it is accepted; a rejected one leaves it and reaches the state menu's note.
  const choose = async (state: ReviewState): Promise<void> => {
    await opts.onState(state);
    showState(state);
  };
  const { onAddToList, conceptActions } = opts;
  const addToList =
    onAddToList === undefined
      ? null
      : iconButton(document, HL_HOVER_MENU_TEXT.addToList, ACTION_ICON_PATH.addToList, "concept-add-list", () => {
          const panel = document.createElement("div");
          showPanel(panel);
          onAddToList(panel, () => showPanel(overlay.host));
        });
  overlay.mount(
    h(HlMenuBody, {
      item,
      offline: opts.offline,
      chip,
      stateMenu: renderStateMenu(item.state, choose),
      addToList,
      conceptActions:
        conceptActions === undefined ? null : renderConceptActions(document, { ...conceptActions, icons: true }),
      onNotThisMeaning,
      onUndoMerge: (mergeId) => opts.client.undoConceptMerge(mergeId),
    }),
  );
  return overlay.host;
}

/**
 * Hover menu for one highlighted word. Hover or focus on `host` opens an absolutely positioned
 * popover at the host's box; the popover renders inside the page's overlay shadow root, so the
 * page DOM holds only the shadow host element. The host's own markup and style are never touched,
 * so no layout shifts. Returns a cleanup that removes every listener and the popover.
 */
export function attachHlHover(host: HTMLElement, opts: HlMenuOptions): () => void {
  const doc = host.ownerDocument;
  const menu = renderHlMenu(opts, (content) => popover.element.replaceChildren(content));
  const popover = createPopover(host, menu);
  const overlay = overlayRoot(doc);
  overlay.shadow.append(popover.element);
  // A listener outside the shadow root sees a target inside it retargeted to the shadow host.
  const inMenu = (next: Node): boolean => popover.element.contains(next) || next === overlay.host;

  const openAt = (): void => {
    claimMenuSlot(doc, closeWord);
    const rect = host.getBoundingClientRect();
    const win = doc.defaultView;
    popover.element.style.position = "absolute";
    popover.element.style.top = `${rect.bottom + HL_MENU_GAP_PX + (win?.scrollY ?? 0)}px`;
    setMenuLeft(popover.element, rect.left, win);
    popover.element.setAttribute("data-anchor", "word");
    popover.open();
  };
  // Moving the pointer from the word into the menu keeps it open.
  const leave = (event: MouseEvent, isOther: (next: Node) => boolean): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && isOther(next)) return;
    closeWord();
  };
  const closeWord = (): void => {
    popover.close();
    releaseMenuSlot(doc, closeWord);
  };
  const onHostLeave = (event: MouseEvent): void => leave(event, inMenu);
  const onMenuLeave = (event: MouseEvent): void => leave(event, (next) => host.contains(next));

  host.addEventListener("mouseenter", openAt);
  host.addEventListener("focus", openAt);
  host.addEventListener("mouseleave", onHostLeave);
  popover.element.addEventListener("mouseleave", onMenuLeave);
  // Tabbing away closes the menu unless focus moves between the word and the menu.
  const onFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && (host.contains(next) || inMenu(next))) return;
    closeWord();
  };
  host.addEventListener("focusout", onFocusOut);
  popover.element.addEventListener("focusout", onFocusOut);

  return () => {
    host.removeEventListener("focusout", onFocusOut);
    popover.element.removeEventListener("focusout", onFocusOut);
    host.removeEventListener("mouseenter", openAt);
    host.removeEventListener("focus", openAt);
    host.removeEventListener("mouseleave", onHostLeave);
    popover.element.removeEventListener("mouseleave", onMenuLeave);
    popover.close();
    popover.element.remove();
  };
}
