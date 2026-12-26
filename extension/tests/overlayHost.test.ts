import { afterEach, describe, expect, it, vi } from "vitest";
import { applyHighlights, clearHighlights, type HighlightResult } from "../src/highlight";
import { attachImageMenus, createOverlayHost } from "../src/overlayHost";
import { attachBlockMenu } from "../src/overlayBlockMenu";
import type { RuntimeLike } from "../src/messages";
import type { ScanConceptItem } from "../src/coreClientTypes";
import { BLOCK_ATTR, MEMBER_ATTR } from "../src/scanner";
import { createLastActionStore, undoMessages } from "../src/ui/undo";
import { queryAllDeep, queryDeep } from "./helpers/shadow";

const MENU = ".hl-hover-menu";
const IMAGE_PIN = ".kata-image-pin";
const IMAGE_MENU = ".kata-image-pin-menu";

/** First match of `selector` in the page or any shadow root, typed; null when none. */
function deep<T extends Element = HTMLElement>(selector: string): T | null {
  return queryDeep(document, selector) as T | null;
}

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

/** One page block with the word SYN, highlighted as concept 7 of topic 3. */
function pageWithHighlight(): HTMLElement {
  document.body.innerHTML = `<p ${BLOCK_ATTR}="b1" ${MEMBER_ATTR}="b1">SYN then ACK</p>`;
  const block = document.querySelector<HTMLElement>(`[${BLOCK_ATTR}="b1"]`);
  if (!block) throw new Error("block missing");
  applyHighlights(document, [
    { blockId: "b1", topic: { id: 3, category: "net", label: "tcp" }, known: false, concepts: [item()] },
  ]);
  return block;
}

/** The highlight result of block b1 (topic 3) with `concepts`; default is two new concepts (the pin minimum). */
function sectionResult(
  concepts: ScanConceptItem[] = [item(), item({ conceptId: 8, word: "ACK" })],
): HighlightResult {
  return { blockId: "b1", topic: { id: 3, category: "net", label: "tcp" }, known: false, concepts };
}

function runtimeFake(): RuntimeLike & { sendMessage: ReturnType<typeof vi.fn> } {
  return {
    onMessage: { addListener: vi.fn() },
    sendMessage: vi.fn(async () => ({ ok: true })),
  };
}

/** Detach of the image menus a test attached; afterEach runs it so no observer outlives the test. */
let detachImages: (() => void) | undefined;

afterEach(() => {
  detachImages?.();
  detachImages = undefined;
  clearHighlights(document);
  document.body.innerHTML = "";
});

describe("overlay host", () => {
  it("shows the section quiz pin for new concepts and sends the mini quiz request on its action", () => {
    const runtime = runtimeFake();
    const overlay = createOverlayHost(runtime);
    pageWithHighlight();
    overlay.attach(document, [sectionResult()]);
    const start = deep<HTMLButtonElement>(".kata-quiz-pin button");
    expect(start?.disabled).toBe(false);
    start?.click();
    expect(runtime.sendMessage).toHaveBeenCalledWith({ type: "panel:miniQuiz" });
    overlay.clear();
    expect(deep(".kata-quiz-pin")).toBeNull();
  });

  it("hides the section quiz pin in focus mode", () => {
    const overlay = createOverlayHost(runtimeFake(), () => ({ focusOn: true, offline: false }));
    pageWithHighlight();
    overlay.attach(document, [sectionResult()]);
    expect(deep(".kata-quiz-pin")).toBeNull();
    overlay.clear();
  });

  it("disables the section quiz pin's action while the core is offline", () => {
    const overlay = createOverlayHost(runtimeFake(), () => ({ focusOn: false, offline: true }));
    pageWithHighlight();
    overlay.attach(document, [sectionResult()]);
    expect(deep<HTMLButtonElement>(".kata-quiz-pin button")?.disabled).toBe(true);
    overlay.clear();
  });

  it("shows no section quiz pin when the section has no new concepts", () => {
    const overlay = createOverlayHost(runtimeFake());
    pageWithHighlight();
    overlay.attach(document, [sectionResult([item({ state: "known" })])]);
    expect(deep(".kata-quiz-pin")).toBeNull();
    overlay.clear();
  });

  it("keeps the overlays out of the page DOM: the page holds only the overlay host", () => {
    const overlay = createOverlayHost(runtimeFake());
    pageWithHighlight();
    overlay.attach(document, [sectionResult()]);
    expect(document.querySelector(".kata-quiz-pin")).toBeNull();
    expect(document.getElementById("kata-overlay-host")?.shadowRoot).not.toBeNull();
    overlay.clear();
  });

  it("puts the block menu rows and Add all in its shadow root, and Add all swaps the card for the list picker", () => {
    const overlay = createOverlayHost(runtimeFake());
    const block = pageWithHighlight();
    overlay.attach(document, [sectionResult([item(), item({ conceptId: 8, label: "ACK" })])]);
    block.dispatchEvent(new MouseEvent("mouseenter"));
    // Direct shadow-root queries, not queryDeep: the rows must not sit in the page's light DOM.
    const shadow = queryDeep(document, "#kata-block-menu-host")?.shadowRoot;
    if (!shadow) throw new Error("block menu has no shadow root");
    expect(shadow.querySelectorAll(".concept-row")).toHaveLength(2);
    shadow.querySelector<HTMLButtonElement>(".block-add-list")?.click();
    expect(shadow.querySelector(".concept-row")).toBeNull();
    expect(shadow.querySelector(".block-add-list")).toBeNull();
    expect(shadow.querySelector("h2")).toBeNull();
    // The body holds only the list picker host, which carries its own shadow root.
    expect(shadow.querySelector(".kata-block-body")?.children).toHaveLength(1);
  });

  it("New list in the picker saves the typed name, shows a duplicate refusal, then returns to the picker", async () => {
    const replies = [{ ok: false, error: "exists", status: 409 }, { ok: true }];
    const runtime = runtimeFake();
    runtime.sendMessage.mockImplementation(async (message: { type: string }) =>
      message.type === "panel:createList" ? replies.shift() : { ok: true, data: [] },
    );
    const overlay = createOverlayHost(runtime);
    const block = pageWithHighlight();
    overlay.attach(document, [sectionResult()]);
    block.dispatchEvent(new MouseEvent("mouseenter"));
    deep<HTMLButtonElement>(".block-add-list")?.click();
    await vi.waitFor(() => expect(deep<HTMLButtonElement>(".list-picker-new")?.disabled).toBe(false));
    deep<HTMLButtonElement>(".list-picker-new")?.click();
    const save = (): void => {
      const field = deep<HTMLInputElement>(".list-name-input");
      if (field) field.value = "  Reading  ";
      deep<HTMLButtonElement>(".list-name-save")?.click();
    };
    save();
    await vi.waitFor(() => expect(deep(".list-picker .menu-status")?.textContent).toBe("A list with this name exists."));
    expect(runtime.sendMessage).toHaveBeenCalledWith({ type: "panel:createList", name: "Reading" });
    save();
    await vi.waitFor(() => expect(deep(".list-picker-new")).not.toBeNull());
    expect(deep(".list-name-input")).toBeNull();
    overlay.clear();
  });

  it("shows a status dot per block concept and the Mixed chip only while their states differ", () => {
    const overlay = createOverlayHost(runtimeFake());
    const block = pageWithHighlight();
    overlay.attach(document, [sectionResult([item(), item({ conceptId: 8, label: "ACK", state: "learning" })])]);
    block.dispatchEvent(new MouseEvent("mouseenter"));
    const shadow = queryDeep(document, "#kata-block-menu-host")?.shadowRoot;
    if (!shadow) throw new Error("block menu has no shadow root");
    const dots = (): (string | null)[] => [...shadow.querySelectorAll(".status-dot")].map((d) => d.getAttribute("aria-label"));
    expect(dots()).toEqual(["New", "Learning"]);
    expect(shadow.querySelector(".mixed-chip")?.textContent).toBe("Mixed");
    expect(shadow.querySelector(".block-bulk .block-add-list")?.getAttribute("aria-label")).toBe("Add all to list");
    shadow.querySelector<HTMLButtonElement>('.block-bulk button[aria-label="Known"]')?.click();
    expect(dots()).toEqual(["Known", "Known"]);
    expect(shadow.querySelector(".mixed-chip")).toBeNull();
    overlay.clear();
  });

  it("the hover menu's review row deletes the word's concept after the confirm and the window", async () => {
    vi.useFakeTimers();
    try {
      const runtime = runtimeFake();
      const overlay = createOverlayHost(runtime);
      pageWithHighlight();
      overlay.attach(document, [sectionResult()]);
      deep<HTMLButtonElement>(`${MENU} .review-row button[aria-label="Delete"]`)?.click();
      deep<HTMLButtonElement>(`${MENU} .confirm-yes`)?.click();
      await vi.runAllTimersAsync();
      expect(runtime.sendMessage).toHaveBeenCalledWith({ type: "panel:deleteConcept", conceptId: 7 });
      overlay.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends one setConcept per concept when a bulk state button is pressed", () => {
    const runtime = runtimeFake();
    const overlay = createOverlayHost(runtime);
    const block = pageWithHighlight();
    overlay.attach(document, [sectionResult([item(), item({ conceptId: 8, label: "ACK" })])]);
    block.dispatchEvent(new MouseEvent("mouseenter"));
    const shadow = queryDeep(document, "#kata-block-menu-host")?.shadowRoot;
    if (!shadow) throw new Error("block menu has no shadow root");
    shadow.querySelector<HTMLButtonElement>('.block-bulk button[aria-label="Known"]')?.click();
    expect(runtime.sendMessage.mock.calls.map((call) => call[0])).toEqual([
      { type: "panel:setConcept", conceptId: 7, state: "known" },
      { type: "panel:setConcept", conceptId: 8, state: "known" },
    ]);
    // The bulk row redraws after the press: the pressed button is now Known.
    expect(shadow.querySelector('.block-bulk button[aria-label="Known"]')?.getAttribute("aria-pressed")).toBe("true");
    overlay.clear();
  });

  it("records the bulk press as one last action with each concept's previous state", () => {
    const store = createLastActionStore();
    const overlay = createOverlayHost(runtimeFake(), undefined, undefined, store);
    const block = pageWithHighlight();
    overlay.attach(document, [sectionResult([item({ state: "new" }), item({ conceptId: 8, label: "ACK", state: "learning" })])]);
    block.dispatchEvent(new MouseEvent("mouseenter"));
    const shadow = queryDeep(document, "#kata-block-menu-host")?.shadowRoot;
    if (!shadow) throw new Error("block menu has no shadow root");
    shadow.querySelector<HTMLButtonElement>('.block-bulk button[aria-label="Known"]')?.click();
    expect(store.current()).toEqual({
      label: "Known",
      changes: [
        { conceptId: 7, previous: "new" },
        { conceptId: 8, previous: "learning" },
      ],
    });
    overlay.clear();
  });

  it("Undo of a bulk press sends each concept back to its previous state, then empties the record", () => {
    const store = createLastActionStore();
    const overlay = createOverlayHost(runtimeFake(), undefined, undefined, store);
    const block = pageWithHighlight();
    overlay.attach(document, [sectionResult([item({ state: "new" }), item({ conceptId: 8, label: "ACK", state: "learning" })])]);
    block.dispatchEvent(new MouseEvent("mouseenter"));
    const shadow = queryDeep(document, "#kata-block-menu-host")?.shadowRoot;
    if (!shadow) throw new Error("block menu has no shadow root");
    shadow.querySelector<HTMLButtonElement>('.block-bulk button[aria-label="Known"]')?.click();
    const action = store.take();
    expect(action).not.toBeNull();
    if (action === null) throw new Error("no action recorded");
    expect(undoMessages(action)).toEqual([
      { type: "panel:setConcept", conceptId: 7, state: "new" },
      { type: "panel:setConcept", conceptId: 8, state: "learning" },
    ]);
    expect(store.current()).toBeNull();
    overlay.clear();
  });

  it("a second bulk press records the states the first press set, not the ones before it", () => {
    const store = createLastActionStore();
    const overlay = createOverlayHost(runtimeFake(), undefined, undefined, store);
    const block = pageWithHighlight();
    overlay.attach(document, [sectionResult([item({ state: "new" }), item({ conceptId: 8, label: "ACK", state: "new" })])]);
    block.dispatchEvent(new MouseEvent("mouseenter"));
    const shadow = queryDeep(document, "#kata-block-menu-host")?.shadowRoot;
    if (!shadow) throw new Error("block menu has no shadow root");
    shadow.querySelector<HTMLButtonElement>('.block-bulk button[aria-label="Known"]')?.click();
    shadow.querySelector<HTMLButtonElement>('.block-bulk button[aria-label="Learning"]')?.click();
    expect(store.current()?.label).toBe("Learning");
    expect(store.current()?.changes).toEqual([
      { conceptId: 7, previous: "known" },
      { conceptId: 8, previous: "known" },
    ]);
    overlay.clear();
  });

  it("a hover press after a bulk press records the bulk state as its previous, so Undo restores that state", () => {
    const store = createLastActionStore();
    const overlay = createOverlayHost(runtimeFake(), undefined, undefined, store);
    const block = pageWithHighlight();
    overlay.attach(document, [sectionResult([item({ state: "new" })])]);
    block.dispatchEvent(new MouseEvent("mouseenter"));
    const shadow = queryDeep(document, "#kata-block-menu-host")?.shadowRoot;
    if (!shadow) throw new Error("block menu has no shadow root");
    shadow.querySelector<HTMLButtonElement>('.block-bulk button[aria-label="Known"]')?.click();
    deep<HTMLButtonElement>(`${MENU} button[aria-label="Learning"]`)?.click();
    expect(store.current()?.changes).toEqual([{ conceptId: 7, previous: "known" }]);
    const action = store.take();
    if (action === null) throw new Error("no action recorded");
    expect(undoMessages(action)).toEqual([{ type: "panel:setConcept", conceptId: 7, state: "known" }]);
    expect(store.stateOf(7)).toBe("known");
    overlay.clear();
  });

  it("attaches one hover menu per highlighted word and removes it on clear", () => {
    const runtime = runtimeFake();
    const overlay = createOverlayHost(runtime);
    pageWithHighlight();
    overlay.attach(document, [{ blockId: "b1", topic: { id: 3, category: "net", label: "tcp" }, known: false, concepts: [item()] }]);
    expect(queryAllDeep(document, MENU)).toHaveLength(1);
    expect(deep(MENU)?.textContent).toContain("SYN");
    overlay.clear();
    expect(queryAllDeep(document, MENU)).toHaveLength(0);
  });

  it("opens the word menu of a span in a body paragraph, which has no group attribute", () => {
    const runtime = runtimeFake();
    const overlay = createOverlayHost(runtime);
    document.body.innerHTML = `<h2 ${BLOCK_ATTR}="b1" ${MEMBER_ATTR}="b1">Title</h2><p ${MEMBER_ATTR}="b1">SYN then ACK</p>`;
    applyHighlights(document, [
      { blockId: "b1", topic: { id: 3, category: "net", label: "tcp" }, known: false, concepts: [item()] },
    ]);
    const span = document.querySelector<HTMLElement>("p span.hl");
    expect(span?.textContent).toBe("SYN");
    overlay.attach(document, [sectionResult([item()])]);
    expect(queryAllDeep(document, MENU)).toHaveLength(1);
    expect(deep(MENU)?.textContent).toContain("SYN");
  });

  it("does not stack menus when attached twice", () => {
    const overlay = createOverlayHost(runtimeFake());
    pageWithHighlight();
    const results = [{ blockId: "b1", topic: { id: 3, category: "net", label: "tcp" }, known: false, concepts: [item()] }];
    overlay.attach(document, results);
    overlay.attach(document, results);
    expect(queryAllDeep(document, MENU)).toHaveLength(1);
  });

  it("sends the state button press to the background as a panel message", async () => {
    const runtime = runtimeFake();
    const overlay = createOverlayHost(runtime);
    pageWithHighlight();
    overlay.attach(document, [{ blockId: "b1", topic: { id: 3, category: "net", label: "tcp" }, known: false, concepts: [item()] }]);
    const button = deep<HTMLButtonElement>(`${MENU} button`);
    if (!button) throw new Error("no state button");
    button.click();
    await vi.waitFor(() => expect(runtime.sendMessage).toHaveBeenCalled());
    expect(runtime.sendMessage.mock.calls[0]?.[0]).toMatchObject({ type: "panel:setConcept", conceptId: 7 });
  });

  it("opens the image menu when its pin is hovered; an image without concepts shows no state buttons", () => {
    const runtime = runtimeFake();
    document.body.innerHTML = `<img id="pic" alt="diagram" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`;
    const img = document.querySelector<HTMLImageElement>("#pic");
    if (!img) throw new Error("image missing");
    detachImages = attachImageMenus(document, runtime);
    img.dispatchEvent(new MouseEvent("mouseenter"));
    const pin = deep<HTMLButtonElement>(IMAGE_PIN);
    if (!pin) throw new Error("no image pin");
    expect(deep(IMAGE_MENU)).toBeNull();
    pin.dispatchEvent(new MouseEvent("mouseenter"));
    expect(deep(IMAGE_MENU)).not.toBeNull();
    expect(queryAllDeep(document, ".state-button")).toHaveLength(0);
    expect(runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("gives the image menu to an image added after the attach", async () => {
    detachImages = attachImageMenus(document, runtimeFake());
    document.body.insertAdjacentHTML("beforeend", `<img id="late" alt="late" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`);
    const img = document.querySelector<HTMLImageElement>("#late");
    if (!img) throw new Error("late image missing");
    // The observer attaches on a microtask, so the hover is retried until the pin listens to it.
    await vi.waitFor(() => {
      img.dispatchEvent(new MouseEvent("mouseenter"));
      expect(deep(IMAGE_PIN)).not.toBeNull();
    });
  });

  it("removes the image pins and menus with its detach", () => {
    document.body.innerHTML = `<img id="pic" alt="diagram" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`;
    const img = document.querySelector<HTMLImageElement>("#pic");
    if (!img) throw new Error("image missing");
    const detach = attachImageMenus(document, runtimeFake());
    img.dispatchEvent(new MouseEvent("mouseenter"));
    expect(deep(IMAGE_PIN)).not.toBeNull();
    detach();
    expect(deep(IMAGE_PIN)).toBeNull();
  });

  it("opens no block or image menu after their detaches, so no listener is left", () => {
    const block = pageWithHighlight();
    const runtime = runtimeFake();
    const detachBlock = attachBlockMenu(document, runtime, createLastActionStore(), block, sectionResult());
    document.body.insertAdjacentHTML(
      "beforeend",
      `<img id="pic" alt="diagram" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">`,
    );
    const img = document.querySelector<HTMLImageElement>("#pic");
    if (!img) throw new Error("image missing");
    const detachImage = attachImageMenus(document, runtime);
    detachImages = detachImage;
    detachBlock();
    detachImage();
    block.dispatchEvent(new MouseEvent("mouseenter"));
    block.dispatchEvent(new FocusEvent("focusin"));
    block.dispatchEvent(new MouseEvent("contextmenu"));
    img.dispatchEvent(new MouseEvent("mouseenter"));
    img.dispatchEvent(new MouseEvent("contextmenu"));
    expect(deep(MENU)).toBeNull();
    expect(deep(IMAGE_PIN)).toBeNull();
    expect(deep(IMAGE_MENU)).toBeNull();
  });
});
