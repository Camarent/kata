import { afterEach, describe, expect, it, vi } from "vitest";
import { applyHighlights, CLASS_HL, clearHighlights, type HighlightResult } from "../src/highlight";
import { createOverlayHost, type OverlayHost } from "../src/overlayHost";
import type { RuntimeLike } from "../src/messages";
import type { ScanConceptItem } from "../src/coreClientTypes";
import { BLOCK_ATTR, MEMBER_ATTR } from "../src/scanner";
import { claimMenuSlot, releaseMenuSlot } from "../src/ui/overlay/menuSlot";
import { overlayRoot } from "../src/ui/overlay/shadowHost";
import { queryDeep } from "./helpers/shadow";

const BLOCK_MENU_HOST = "#kata-block-menu-host";
const WORD_POPOVER = ".kata-popover";

function item(over: Partial<ScanConceptItem> = {}): ScanConceptItem {
  return {
    word: "SYN",
    conceptId: 7,
    label: "SYN",
    definition: "first step of the TCP handshake",
    state: "new",
    candidates: [],
    ...over,
  };
}

/** One page block with the word SYN (a marked word) and the plain word ACK. */
function pageWithHighlight(): { block: HTMLElement; word: HTMLElement } {
  document.body.innerHTML = `<p ${BLOCK_ATTR}="b1" ${MEMBER_ATTR}="b1">SYN then ACK</p>`;
  const block = document.querySelector<HTMLElement>(`[${BLOCK_ATTR}="b1"]`);
  if (!block) throw new Error("block missing");
  applyHighlights(document, [
    { blockId: "b1", topic: { id: 3, category: "net", label: "tcp" }, known: false, concepts: [item()] },
  ]);
  const word = block.querySelector<HTMLElement>(`.${CLASS_HL}`);
  if (!word) throw new Error("highlight missing");
  return { block, word };
}

function sectionResult(): HighlightResult {
  return {
    blockId: "b1",
    topic: { id: 3, category: "net", label: "tcp" },
    known: false,
    concepts: [item(), item({ conceptId: 8, word: "ACK" })],
  };
}

function runtimeFake(): RuntimeLike {
  return {
    onMessage: { addListener: vi.fn() },
    sendMessage: vi.fn(async () => ({ ok: true })),
  };
}

let overlay: OverlayHost | undefined;

afterEach(() => {
  overlay?.clear();
  overlay = undefined;
  clearHighlights(document);
  document.body.innerHTML = "";
});

describe("claimMenuSlot", () => {
  it("claiming a second menu closes the first one", () => {
    const first = vi.fn();
    const second = vi.fn();
    claimMenuSlot(document, first);
    claimMenuSlot(document, second);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it("releasing the open menu leaves the slot empty: the next claim closes nothing", () => {
    const first = vi.fn();
    const second = vi.fn();
    claimMenuSlot(document, first);
    releaseMenuSlot(document, first);
    claimMenuSlot(document, second);
    expect(first).not.toHaveBeenCalled();
  });

  it("releasing a menu that is not open does not clear the open one", () => {
    const first = vi.fn();
    const second = vi.fn();
    claimMenuSlot(document, first);
    releaseMenuSlot(document, second);
    claimMenuSlot(document, second);
    expect(first).toHaveBeenCalledTimes(1);
  });
});

describe("one page menu at a time", () => {
  it("hovering a marked word opens its word menu and closes the open block menu", () => {
    const { block, word } = pageWithHighlight();
    overlay = createOverlayHost(runtimeFake());
    overlay.attach(document, [sectionResult()]);
    block.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(queryDeep(document, BLOCK_MENU_HOST)).not.toBeNull();
    word.dispatchEvent(new MouseEvent("mouseenter"));
    expect(queryDeep(document, BLOCK_MENU_HOST)).toBeNull();
    expect(queryDeep<HTMLElement>(document, WORD_POPOVER)?.hidden).toBe(false);
  });
});

describe("block menu and the marked words", () => {
  it("a pointer over a marked word does not open the block menu", () => {
    const { word } = pageWithHighlight();
    overlay = createOverlayHost(runtimeFake());
    overlay.attach(document, [sectionResult()]);
    word.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(queryDeep(document, BLOCK_MENU_HOST)).toBeNull();
  });

  it("entering the block on a marked word does not mount the block menu", () => {
    const { block, word } = pageWithHighlight();
    overlay = createOverlayHost(runtimeFake());
    overlay.attach(document, [sectionResult()]);
    block.dispatchEvent(new MouseEvent("mouseenter"));
    word.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(queryDeep(document, BLOCK_MENU_HOST)).toBeNull();
  });

  it("the pointer on the rest of the block opens the block menu", () => {
    const { block } = pageWithHighlight();
    overlay = createOverlayHost(runtimeFake());
    overlay.attach(document, [sectionResult()]);
    block.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(queryDeep(document, BLOCK_MENU_HOST)).not.toBeNull();
  });
});

describe("block menu stays open on the way into it", () => {
  it("a pointer moving from the block to the overlay host keeps the block menu open", () => {
    const { block } = pageWithHighlight();
    overlay = createOverlayHost(runtimeFake());
    overlay.attach(document, [sectionResult()]);
    block.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    block.dispatchEvent(new MouseEvent("mouseleave", { relatedTarget: overlayRoot(document).host }));
    expect(queryDeep(document, BLOCK_MENU_HOST)).not.toBeNull();
  });

  it("a pointer leaving the block to the page closes the block menu", () => {
    const { block } = pageWithHighlight();
    overlay = createOverlayHost(runtimeFake());
    overlay.attach(document, [sectionResult()]);
    block.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    block.dispatchEvent(new MouseEvent("mouseleave", { relatedTarget: document.body }));
    expect(queryDeep(document, BLOCK_MENU_HOST)).toBeNull();
  });
});
