import { h, type ComponentChild } from "preact";
import type { CoreClient } from "../../coreClient";
import type { ScanConceptItem } from "../../coreClientTypes";
import type { ReviewState } from "../../messages";
import { createPopover } from "../popover";
import { renderStateMenu } from "../stateMenu";
import { HL_HOVER_MENU_TEXT } from "../strings";
import { createShadowHost } from "./shadowHost";
import { renderWhichOne } from "./whichOne";
import { overlayRoot } from "./shadowHost";

/** Id of the host element that carries the concept menu's shadow root. */
const HL_MENU_HOST_ID = "kata-hl-menu-host";

/** Props of the concept menu body: the state menu is a DOM element built by renderStateMenu. */
interface HlMenuBodyProps {
  item: ScanConceptItem;
  offline: boolean;
  stateMenu: HTMLElement;
  /** Opens the "Which one?" list; absent when the word has no candidate meaning. */
  onNotThisMeaning?: (() => void) | undefined;
}

/** Concept menu body as a Preact component: concept name, definition, state buttons, "Not this meaning". */
function HlMenuBody({ item, offline, stateMenu, onNotThisMeaning }: HlMenuBodyProps): ComponentChild {
  return h(
    "div",
    { className: "hl-hover-menu" },
    h("h2", { className: "concept" }, item.label),
    item.definition !== "" && h("p", { className: "definition" }, item.definition),
    // The state menu keeps its own DOM and events; it is placed into this slot once.
    h("div", { ref: (slot: HTMLElement | null) => slot?.replaceChildren(stateMenu) }),
    offline && h("p", { className: "offline" }, HL_HOVER_MENU_TEXT.offline),
    onNotThisMeaning === undefined
      ? h("p", { className: "no-meaning" }, HL_HOVER_MENU_TEXT.noMeaning)
      : // The icon button is drawn only with a definition; its name is in title and aria-label.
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
              h("path", { d: "M6 6l12 12M18 6L6 18" }),
            ),
          ),
  );
}

export interface HlMenuOptions {
  topicId: number;
  /** The word as written on the page. */
  word: string;
  item: ScanConceptItem;
  offline: boolean;
  client: Pick<CoreClient, "chooseConcept" | "reassignConcept">;
  /** Sets the concept state chosen with the New / Learning / Known buttons. */
  onState: (state: ReviewState) => void | Promise<void>;
}

/**
 * Concept menu body: concept name, definition line, New / Learning / Known buttons and
 * "Not this meaning". `showPanel` swaps the body to another panel (the "Which one?" list).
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
  overlay.mount(
    h(HlMenuBody, {
      item,
      offline: opts.offline,
      stateMenu: renderStateMenu(item.state, opts.onState),
      onNotThisMeaning,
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
    const rect = host.getBoundingClientRect();
    const win = doc.defaultView;
    popover.element.style.position = "absolute";
    popover.element.style.top = `${rect.bottom + (win?.scrollY ?? 0)}px`;
    popover.element.style.left = `${rect.left + (win?.scrollX ?? 0)}px`;
    popover.open();
  };
  // Moving the pointer from the word into the menu keeps it open.
  const leave = (event: MouseEvent, isOther: (next: Node) => boolean): void => {
    const next = event.relatedTarget;
    if (next instanceof Node && isOther(next)) return;
    popover.close();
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
    popover.close();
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
