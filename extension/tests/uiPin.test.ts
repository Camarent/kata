import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Pin, type PinActions, mountPin } from "../src/ui/card/pin";
import { PinPositionStore, clampPinPosition } from "../src/ui/card/pinPosition";
import type { StorageArea } from "../src/tokenStore";
import { CARD_RULES_CSS } from "../src/ui/cardCss";
import { EXAM_MODE_TEXT } from "../src/ui/strings";

/** Stand-in for the exam-mode flag: `on` is the flag, `listeners` hear its changes, `toggles` log the menu. */
const exam = vi.hoisted(() => ({
  on: false,
  listeners: new Set<() => void>(),
  toggles: [] as boolean[],
}));

vi.mock("../src/examModeContent", () => ({
  contentExamMode: () => ({
    isOn: () => exam.on,
    subscribe(listener: () => void) {
      exam.listeners.add(listener);
      return () => {
        exam.listeners.delete(listener);
      };
    },
  }),
  toggleExamMode(on: boolean) {
    exam.toggles.push(on);
  },
}));

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** In-memory chrome.storage.local stand-in; `fail` makes every call reject. */
function fakeArea(fail = false): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  const guard = (): void => {
    if (fail) throw new Error("storage blocked");
  };
  return {
    data,
    async get(key) {
      guard();
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items) {
      guard();
      Object.assign(data, items);
    },
    async remove(key) {
      guard();
      delete data[key];
    },
  };
}

function setViewport(width: number, height: number): void {
  window.innerWidth = width;
  window.innerHeight = height;
}

function pointer(type: string, clientX: number, clientY: number): void {
  document.dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true }));
}

describe("clampPinPosition", () => {
  const pin = { width: 100, height: 50 };

  it("keeps an inside position unchanged", () => {
    expect(clampPinPosition({ x: 10, y: 20 }, { width: 400, height: 300 }, pin)).toEqual({ x: 10, y: 20 });
  });

  it("pulls a position past the right and bottom edge back inside", () => {
    expect(clampPinPosition({ x: 900, y: 700 }, { width: 400, height: 300 }, pin)).toEqual({ x: 300, y: 250 });
  });

  it("moves a negative position to the origin", () => {
    expect(clampPinPosition({ x: -5, y: -9 }, { width: 400, height: 300 }, pin)).toEqual({ x: 0, y: 0 });
  });

  it("sits at 0 when the pin is larger than the viewport", () => {
    expect(clampPinPosition({ x: 30, y: 30 }, { width: 80, height: 20 }, pin)).toEqual({ x: 0, y: 0 });
  });
});

describe("PinPositionStore", () => {
  it("saves {x, y} under extension storage and loads it back", async () => {
    const area = fakeArea();
    await new PinPositionStore(area).save({ x: 12, y: 34 });
    expect(area.data["kata.pinPosition"]).toEqual({ x: 12, y: 34 });
    expect(await new PinPositionStore(area).load()).toEqual({ x: 12, y: 34 });
  });

  it("loads null when nothing is stored", async () => {
    expect(await new PinPositionStore(fakeArea()).load()).toBeNull();
  });

  it("ignores a malformed stored value", async () => {
    const area = fakeArea();
    area.data["kata.pinPosition"] = { x: "left", y: 3 };
    expect(await new PinPositionStore(area).load()).toBeNull();
  });

  it("keeps the position in memory when storage is blocked", async () => {
    const store = new PinPositionStore(fakeArea(true));
    await store.save({ x: 7, y: 8 });
    expect(await store.load()).toEqual({ x: 7, y: 8 });
  });
});

describe("mountPin", () => {
  let parent: HTMLElement;
  let pins: Pin[];
  let savedWidth: number;
  let savedHeight: number;

  const setPointerCapture = vi.fn();

  beforeEach(() => {
    savedWidth = window.innerWidth;
    savedHeight = window.innerHeight;
    setViewport(400, 300);
    parent = document.createElement("div");
    document.body.append(parent);
    pins = [];
    // jsdom has no pointer capture: the grip's capture call needs a stand-in.
    Object.defineProperty(Element.prototype, "setPointerCapture", { value: setPointerCapture, configurable: true });
  });

  afterEach(() => {
    for (const pin of pins) pin.dispose();
    parent.remove();
    setViewport(savedWidth, savedHeight);
    setPointerCapture.mockClear();
    delete (Element.prototype as Partial<Element>).setPointerCapture;
  });

  const mount = async (
    store: PinPositionStore,
    lastAction: string | null = "Known",
    scan: Pick<PinActions, "onScan" | "onStop"> = {},
  ) => {
    const calls = { undo: 0 };
    const pin = await mountPin(parent, store, {
      lastAction: () => lastAction,
      onUndo: () => {
        calls.undo += 1;
      },
      ...scan,
    });
    pins.push(pin);
    return { pin, calls };
  };

  it("drags to a new spot, clamps it and saves it once on release", async () => {
    const area = fakeArea();
    const store = new PinPositionStore(area);
    const { pin } = await mount(store);
    const grip = pin.element.querySelector<HTMLElement>(".drag");
    grip?.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true }));
    pointer("pointermove", 50, 40);
    pointer("pointermove", 5000, 5000);
    expect(pin.element.style.left).toBe("400px");
    expect(pin.element.style.top).toBe("300px");
    expect(area.data["kata.pinPosition"]).toBeUndefined();
    pointer("pointerup", 5000, 5000);
    expect(area.data["kata.pinPosition"]).toEqual({ x: 400, y: 300 });
    pointer("pointermove", 1, 1);
    expect(pin.element.style.left).toBe("400px");
  });

  it("blocks text selection while the grip is dragged and restores it on release", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    const grip = pin.element.querySelector<HTMLElement>(".drag");
    const down = new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true, cancelable: true });
    grip?.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(setPointerCapture).toHaveBeenCalledTimes(1);
    expect(document.documentElement.style.userSelect).toBe("none");
    pointer("pointerup", 0, 0);
    expect(document.documentElement.style.userSelect).toBe("");
  });

  it("restores text selection when the drag is cancelled", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    const grip = pin.element.querySelector<HTMLElement>(".drag");
    grip?.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true, cancelable: true }));
    expect(document.documentElement.style.userSelect).toBe("none");
    pointer("pointercancel", 0, 0);
    expect(document.documentElement.style.userSelect).toBe("");
  });

  it("ignores a second pointer on the grip while a drag runs, so selection is restored", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    const grip = pin.element.querySelector<HTMLElement>(".drag");
    grip?.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true, cancelable: true }));
    grip?.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true, cancelable: true }));
    expect(setPointerCapture).toHaveBeenCalledTimes(1);
    expect(document.documentElement.style.userSelect).toBe("none");
    pointer("pointerup", 0, 0);
    expect(document.documentElement.style.userSelect).toBe("");
  });

  it("titles the grip Drag and drags the collapsed pin by its grip", async () => {
    const area = fakeArea();
    const { pin } = await mount(new PinPositionStore(area));
    expect(pin.element.querySelector<HTMLElement>(".drag")?.title).toBe("Drag");
    pin.collapse();
    const grip = [...pin.element.querySelectorAll<HTMLElement>(".drag")].find((el) => !el.closest("[hidden]"));
    expect(grip?.title).toBe("Drag");
    grip?.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true }));
    pointer("pointermove", 50, 40);
    pointer("pointerup", 50, 40);
    expect(pin.collapsed).toBe(true);
    expect(area.data["kata.pinPosition"]).toEqual({ x: 50, y: 40 });
  });

  it("restores a stored position clamped to a smaller viewport", async () => {
    const area = fakeArea();
    area.data["kata.pinPosition"] = { x: 350, y: 250 };
    setViewport(200, 200);
    const { pin } = await mount(new PinPositionStore(area));
    expect(pin.element.style.left).toBe("200px");
    expect(pin.element.style.top).toBe("200px");
  });

  it("clamps the first spot inside the viewport when nothing is stored", async () => {
    // The card rect sits past the right and bottom edges of a 200x200 viewport; no stored position.
    const measured = { left: 300, top: 300, right: 340, bottom: 340, width: 40, height: 40 };
    const spy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockReturnValue({ ...measured, x: 300, y: 300, toJSON: () => ({}) } as DOMRect);
    try {
      setViewport(200, 200);
      const { pin } = await mount(new PinPositionStore(fakeArea()));
      expect(pin.element.style.left).toBe("200px");
      expect(pin.element.style.top).toBe("200px");
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the CSS default spot when the card measures 0,0 and nothing is stored", async () => {
    // jsdom lays nothing out: the card rect is 0,0, like a hidden card. No explicit spot is set.
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    expect(pin.element.style.left).toBe("");
    expect(pin.element.style.top).toBe("");
  });

  it("clamps the first spot once a hidden card gets a size", async () => {
    // Hidden at mount (0,0), then laid out past the right and bottom edges of a 200x200 viewport.
    const hidden = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    const shown = { left: 300, top: 300, right: 340, bottom: 340, width: 40, height: 40 };
    let rect = hidden;
    const spy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(() => ({ ...rect, x: rect.left, y: rect.top, toJSON: () => ({}) }) as DOMRect);
    const hooks: { notify?: () => void } = {};
    const observed = { disconnected: false };
    class FakeResizeObserver {
      constructor(callback: () => void) {
        hooks.notify = callback;
      }
      observe(): void {}
      disconnect(): void {
        observed.disconnected = true;
      }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    try {
      setViewport(200, 200);
      const { pin } = await mount(new PinPositionStore(fakeArea()));
      expect(pin.element.style.left).toBe("");
      rect = shown;
      hooks.notify?.();
      expect(pin.element.style.left).toBe("200px");
      expect(pin.element.style.top).toBe("200px");
      expect(observed.disconnected).toBe(true);
    } finally {
      spy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("reclamps on window resize without saving", async () => {
    const area = fakeArea();
    area.data["kata.pinPosition"] = { x: 350, y: 250 };
    const { pin } = await mount(new PinPositionStore(area));
    setViewport(100, 100);
    window.dispatchEvent(new Event("resize"));
    expect(pin.element.style.left).toBe("100px");
    expect(area.data["kata.pinPosition"]).toEqual({ x: 350, y: 250 });
  });

  it("collapses to the icon screen and expands again", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    expect(pin.element.dataset.screen).toBe("pin");
    pin.element.querySelector<HTMLButtonElement>('button[aria-label="Collapse pin"]')?.click();
    expect(pin.collapsed).toBe(true);
    expect(pin.element.dataset.screen).toBe("pin-collapsed");
    const open = pin.element.querySelector<HTMLButtonElement>('button[aria-label="Open pin"]');
    expect(open?.hidden).toBe(false);
    open?.click();
    expect(pin.collapsed).toBe(false);
    expect(pin.element.dataset.screen).toBe("pin");
  });

  it("closes an open mini-menu when the pin collapses", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.element.querySelector<HTMLButtonElement>('button[aria-label="kata"]')?.click();
    expect(pin.menuOpen).toBe(true);
    pin.collapse();
    expect(pin.menuOpen).toBe(false);
  });

  it("shows one Undo in the mini-menu and calls onUndo once", async () => {
    const { pin, calls } = await mount(new PinPositionStore(fakeArea()));
    pin.element.querySelector<HTMLButtonElement>('button[aria-label="kata"]')?.click();
    const buttons = pin.element.querySelectorAll<HTMLButtonElement>(".pin-menu .menu-undo");
    expect(buttons.length).toBe(1);
    expect(buttons[0]?.textContent).toBe("Undo");
    buttons[0]?.click();
    expect(calls.undo).toBe(1);
    expect(pin.menuOpen).toBe(false);
  });

  it("with no action: Undo is disabled, titled nothing to undo, and no action text shows", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()), null);
    pin.element.querySelector<HTMLButtonElement>('button[aria-label="kata"]')?.click();
    const undo = pin.element.querySelector<HTMLButtonElement>(".pin-menu .menu-undo");
    expect(undo?.disabled).toBe(true);
    expect(undo?.title).toBe("Nothing to undo");
    expect(pin.element.querySelector(".pin-menu .menu-note")).toBeNull();
  });

  it("with one action: the action text shows and Undo is enabled", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()), "Known");
    pin.element.querySelector<HTMLButtonElement>('button[aria-label="kata"]')?.click();
    const undo = pin.element.querySelector<HTMLButtonElement>(".pin-menu .menu-undo");
    expect(undo?.disabled).toBe(false);
    expect(undo?.title).toBe("Undo: Known");
    expect(pin.element.querySelector(".pin-menu .menu-note")?.textContent).toBe("Known");
  });

  it("after Undo the record is empty: Undo is disabled again", async () => {
    // A fake store: onUndo empties the record, as the content script does.
    let last: string | null = "Known";
    const pin = await mountPin(parent, new PinPositionStore(fakeArea()), {
      lastAction: () => last,
      onUndo: () => {
        last = null;
      },
    });
    pins.push(pin);
    pin.element.querySelector<HTMLButtonElement>('button[aria-label="kata"]')?.click();
    pin.element.querySelector<HTMLButtonElement>(".pin-menu .menu-undo")?.click();
    pin.element.querySelector<HTMLButtonElement>('button[aria-label="kata"]')?.click();
    const undo = pin.element.querySelector<HTMLButtonElement>(".pin-menu .menu-undo");
    expect(undo?.disabled).toBe(true);
  });

  it("closes the mini-menu on Escape", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.element.querySelector<HTMLButtonElement>('button[aria-label="kata"]')?.click();
    expect(pin.menuOpen).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    expect(pin.menuOpen).toBe(false);
  });

  describe("open menu side near a viewport edge", () => {
    const MENU_HEIGHT = 120;
    const MENU_WIDTH = 260;

    // Mocks the pin box at (left, top)-(right, top + 40) and the open menu's size; restores both after.
    const measure = (left: number, top: number, right: number) => {
      const box = { left, top, right, bottom: top + 40, x: left, y: top, width: right - left, height: 40 };
      const rect = vi
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockReturnValue({ ...box, toJSON: () => ({}) } as DOMRect);
      const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(MENU_HEIGHT);
      const width = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(MENU_WIDTH);
      return () => {
        rect.mockRestore();
        height.mockRestore();
        width.mockRestore();
      };
    };

    const openAt = async (left: number, top: number, right: number) => {
      const restore = measure(left, top, right);
      try {
        const { pin } = await mount(new PinPositionStore(fakeArea()));
        pin.element.querySelector<HTMLButtonElement>('button[aria-label="kata"]')?.click();
        return pin.element;
      } finally {
        restore();
      }
    };

    it("keeps the menu above and right-aligned when there is room", async () => {
      const root = await openAt(200, 150, 300);
      expect(root.classList.contains("menu-below")).toBe(false);
      expect(root.classList.contains("menu-align-left")).toBe(false);
    });

    it("flips the menu below the pin when there is no room above it", async () => {
      const root = await openAt(200, 10, 300);
      expect(root.classList.contains("menu-below")).toBe(true);
      expect(root.classList.contains("menu-align-left")).toBe(false);
    });

    it("aligns the menu to the pin's left edge when there is no room to its left", async () => {
      const root = await openAt(0, 150, 40);
      expect(root.classList.contains("menu-align-left")).toBe(true);
      expect(root.classList.contains("menu-below")).toBe(false);
    });
  });

  it("shows the not-scanned text and the scan button while idle", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.setStatus({ status: "idle" });
    expect(pin.element.querySelector(".scan-status")?.textContent).toBe("Not scanned");
    expect(pin.element.querySelector<HTMLButtonElement>(".menu-scan")?.hidden).toBe(false);
  });

  it("hides the stop button when idle", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.setStatus({ status: "idle" });
    expect(pin.element.querySelector<HTMLButtonElement>(".menu-stop")?.hidden).toBe(true);
  });

  it("shows chunk n of m, the provider and the model, with the stop button while running", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.setStatus({ status: "running", chunk: 2, total: 5, provider: "local", model: "m1" });
    expect(pin.element.querySelector(".scan-status")?.textContent).toBe("Scanning chunk 2 of 5");
    expect(pin.element.querySelector(".scan-model")?.textContent).toBe("Provider: local Model: m1");
    expect(pin.element.querySelector<HTMLButtonElement>(".menu-stop")?.hidden).toBe(false);
    expect(pin.element.querySelector<HTMLButtonElement>(".menu-scan")?.hidden).toBe(true);
  });

  it("shows the scanning text without chunk numbers when the total is unknown", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.setStatus({ status: "running" });
    expect(pin.element.querySelector(".scan-status")?.textContent).toBe("Scanning");
    expect(pin.element.querySelector(".scan-model")).toBeNull();
  });

  it("shows the scanning text without the chunk number when only the chunk is known", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.setStatus({ status: "running", chunk: 2 });
    expect(pin.element.querySelector(".scan-status")?.textContent).toBe("Scanning");
  });

  it("shows the done text with neither scan nor stop button", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.setStatus({ status: "done" });
    expect(pin.element.querySelector(".scan-status")?.textContent).toBe("Scan done");
    expect(pin.element.querySelector<HTMLButtonElement>(".menu-scan")?.hidden).toBe(true);
    expect(pin.element.querySelector<HTMLButtonElement>(".menu-stop")?.hidden).toBe(true);
  });

  it("shows the failed text with neither scan nor stop button", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.setStatus({ status: "failed" });
    expect(pin.element.querySelector(".scan-status")?.textContent).toBe("Scan failed");
    expect(pin.element.querySelector<HTMLButtonElement>(".menu-scan")?.hidden).toBe(true);
  });

  it("calls onScan and onStop from the scan and stop buttons", async () => {
    const calls = { scan: 0, stop: 0 };
    const { pin } = await mount(new PinPositionStore(fakeArea()), true, {
      onScan: () => {
        calls.scan += 1;
      },
      onStop: () => {
        calls.stop += 1;
      },
    });
    pin.setStatus({ status: "idle" });
    pin.element.querySelector<HTMLButtonElement>(".menu-scan")?.click();
    pin.setStatus({ status: "running" });
    pin.element.querySelector<HTMLButtonElement>(".menu-stop")?.click();
    expect(calls).toEqual({ scan: 1, stop: 1 });
  });
});

describe("mountPin exam-mode dot and menu entry", () => {
  let parent: HTMLElement;
  let pins: Pin[];

  beforeEach(() => {
    exam.on = false;
    exam.listeners.clear();
    exam.toggles.length = 0;
    parent = document.createElement("div");
    document.body.append(parent);
    pins = [];
  });

  afterEach(() => {
    for (const pin of pins) pin.dispose();
    parent.remove();
  });

  const mount = async (): Promise<Pin> => {
    const pin = await mountPin(parent, new PinPositionStore(fakeArea()), {
      lastAction: () => "Known",
      onUndo: () => undefined,
    });
    pins.push(pin);
    return pin;
  };
  const dot = (pin: Pin): Element | null => pin.element.querySelector(".pin-exam-dot");
  /** Fires the flag change the way storage does: the flag moves, then every listener hears it. */
  const flagChanges = (on: boolean): void => {
    exam.on = on;
    for (const listener of exam.listeners) listener();
  };

  it("shows no exam dot and the normal tooltip while exam mode is off", async () => {
    const pin = await mount();
    expect(dot(pin)).toBeNull();
    expect(pin.element.querySelector('button[aria-label="kata"]')?.getAttribute("title")).toBe("kata");
  });

  it("shows the exam dot and the exam tooltip while exam mode is on", async () => {
    exam.on = true;
    const pin = await mount();
    expect(dot(pin)).not.toBeNull();
    const pinButtons = pin.element.querySelectorAll<HTMLButtonElement>("button.pinbtn");
    for (const button of pinButtons) {
      expect(button.title).toBe(EXAM_MODE_TEXT.pinTooltip);
      expect(button.getAttribute("aria-label")).toBe(EXAM_MODE_TEXT.pinTooltip);
    }
  });

  it("shows and hides the dot when the flag changes in another tab", async () => {
    const pin = await mount();
    flagChanges(true);
    expect(dot(pin)).not.toBeNull();
    flagChanges(false);
    expect(dot(pin)).toBeNull();
  });

  it("stops following the flag after dispose", async () => {
    const pin = await mount();
    pin.dispose();
    pins.length = 0;
    expect(exam.listeners.size).toBe(0);
  });

  it("sends exam mode on once when the menu entry is clicked while off", async () => {
    const pin = await mount();
    pin.element.querySelector<HTMLButtonElement>('button[aria-label="kata"]')?.click();
    pin.element.querySelector<HTMLButtonElement>(".pin-menu .menu-exam-mode")?.click();
    expect(exam.toggles).toEqual([true]);
    expect(pin.menuOpen).toBe(false);
  });

  it("sends exam mode off when the menu entry is clicked while on", async () => {
    exam.on = true;
    const pin = await mount();
    pin.element.querySelector<HTMLButtonElement>("button.pinbtn")?.click();
    pin.element.querySelector<HTMLButtonElement>(".pin-menu .menu-exam-mode")?.click();
    expect(exam.toggles).toEqual([false]);
  });

  it("labels the menu entry with the inventory string", async () => {
    const pin = await mount();
    expect(pin.element.querySelector(".pin-menu .menu-exam-mode")?.textContent).toBe(EXAM_MODE_TEXT.pinMenu);
  });
});

describe("mountPin mascot, count and alert", () => {
  let parent: HTMLElement;
  let pins: Pin[];

  beforeEach(() => {
    parent = document.createElement("div");
    document.body.append(parent);
    pins = [];
  });

  afterEach(() => {
    for (const pin of pins) pin.dispose();
    parent.remove();
  });

  const mount = async (): Promise<Pin> => {
    const pin = await mountPin(parent, new PinPositionStore(fakeArea()), {
      lastAction: () => null,
      onUndo: () => undefined,
    });
    pins.push(pin);
    return pin;
  };
  const countText = (pin: Pin): string | null | undefined => pin.element.querySelector(".pincount")?.textContent;
  const mascot = (pin: Pin): HTMLElement | null => pin.element.querySelector<HTMLElement>(".pinwrap .pinbtn");

  it("draws the mascot pin in both pin buttons, with the accent head and no smiley", async () => {
    const pin = await mount();
    const icons = pin.element.querySelectorAll(".pinbtn svg");
    expect(icons).toHaveLength(2);
    for (const icon of icons) {
      expect(icon.querySelector("rect")?.getAttribute("fill")).toBe("var(--color-accent)");
      expect(icon.querySelector('circle[r="10"]')).toBeNull();
    }
  });

  it("shows the plain name and no alert while no scan has counted new concepts", async () => {
    const pin = await mount();
    expect(countText(pin)).toBe("kata");
    expect(mascot(pin)?.classList.contains("alert")).toBe(false);
  });

  it("shows the new count and the alert from three new concepts up", async () => {
    const pin = await mount();
    pin.setPage({ newCount: 3, focusOn: false, serverDown: false });
    expect(countText(pin)).toBe("3 new");
    expect(mascot(pin)?.classList.contains("alert")).toBe(true);
    pin.setPage({ newCount: 2, focusOn: false, serverDown: false });
    expect(countText(pin)).toBe("kata");
    expect(mascot(pin)?.classList.contains("alert")).toBe(false);
  });

  it("shows focus mode with no alert, even with many new concepts", async () => {
    const pin = await mount();
    pin.setPage({ newCount: 9, focusOn: true, serverDown: false });
    expect(countText(pin)).toBe("Focus mode is on.");
    expect(mascot(pin)?.classList.contains("alert")).toBe(false);
  });

  it("shows server down first, over focus mode and the count, with no alert", async () => {
    const pin = await mount();
    pin.setPage({ newCount: 9, focusOn: true, serverDown: true });
    expect(countText(pin)).toBe("Server down");
    expect(mascot(pin)?.classList.contains("alert")).toBe(false);
  });

  it("stops the alert wiggle under reduced motion", () => {
    const rule = "@media (prefers-reduced-motion: reduce) { .pinbtn.alert svg { animation: none; } }";
    expect(CARD_RULES_CSS).toContain(rule);
  });
});
