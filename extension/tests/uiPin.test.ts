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

// Drag events aimed at window: the pin listens on window in the capture phase.
function windowPointer(type: string, clientX: number, clientY: number): void {
  window.dispatchEvent(new MouseEvent(type, { clientX, clientY, bubbles: true }));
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
    actions: Pick<PinActions, "onMascot" | "onIconOpen" | "onMoved"> = {},
  ) => {
    const calls = { undo: 0 };
    const pin = await mountPin(parent, store, {
      lastAction: () => lastAction,
      onUndo: () => {
        calls.undo += 1;
      },
      ...actions,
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

  it("keeps the drag when a page stops the drag events at window capture, and saves once", async () => {
    const area = fakeArea();
    const store = new PinPositionStore(area);
    const { pin } = await mount(store);
    const grip = pin.element.querySelector<HTMLElement>(".drag");
    const setSpy = vi.spyOn(area, "set");
    // A hostile page: its window capture listener stops the drag events before the document sees them.
    const swallow = (event: Event): void => event.stopPropagation();
    const types = ["pointermove", "pointerup"];
    for (const type of types) window.addEventListener(type, swallow, true);
    try {
      grip?.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true }));
      windowPointer("pointermove", 50, 40);
      expect(pin.element.style.left).toBe("50px");
      expect(pin.element.style.top).toBe("40px");
      windowPointer("pointerup", 50, 40);
    } finally {
      for (const type of types) window.removeEventListener(type, swallow, true);
    }
    expect(area.data["kata.pinPosition"]).toEqual({ x: 50, y: 40 });
    expect(setSpy).toHaveBeenCalledTimes(1);
    expect(setSpy).toHaveBeenCalledWith({ "kata.pinPosition": { x: 50, y: 40 } });
    windowPointer("pointermove", 1, 1);
    expect(pin.element.style.left).toBe("50px");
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

  it("reports the pin's box on each drag move, so the cards can follow it", async () => {
    const onMoved = vi.fn();
    const { pin } = await mount(new PinPositionStore(fakeArea()), "Known", { onMoved });
    const grip = pin.element.querySelector<HTMLElement>(".drag");
    grip?.dispatchEvent(new MouseEvent("pointerdown", { clientX: 0, clientY: 0, bubbles: true }));
    const before = onMoved.mock.calls.length;
    pointer("pointermove", 50, 40);
    expect(onMoved.mock.calls.length).toBeGreaterThan(before);
    pointer("pointerup", 50, 40);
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
    // The pin measures 40x40 (getBoundingClientRect, as place() reads it), so the clamped spot is 160,160.
    const measured = { left: 300, top: 300, right: 340, bottom: 340, width: 40, height: 40 };
    const spy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockReturnValue({ ...measured, x: 300, y: 300, toJSON: () => ({}) } as DOMRect);
    try {
      setViewport(200, 200);
      const { pin } = await mount(new PinPositionStore(fakeArea()));
      expect(pin.element.style.left).toBe("160px");
      expect(pin.element.style.top).toBe("160px");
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
      // The pin measures 40x40 once shown, so the 200x200 viewport clamps the spot to 160,160.
      expect(pin.element.style.left).toBe("160px");
      expect(pin.element.style.top).toBe("160px");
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

  it("the bar holds grip, mascot, Undo, count, connection dot and cross, with no popover", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    const order = [...pin.element.querySelectorAll<HTMLElement>(".pinwrap > *")].map((el) => el.className);
    expect(order).toEqual(["drag", "pinbtn", "pin-undo", "pincount", "pin-conn", "x"]);
    expect(pin.element.querySelector(".pin-menu, .kata-popover")).toBeNull();
    expect(pin.element.classList.contains("menu-below")).toBe(false);
    expect(pin.element.classList.contains("menu-align-left")).toBe(false);
  });

  it("the Undo button on the bar calls onUndo once", async () => {
    const { pin, calls } = await mount(new PinPositionStore(fakeArea()));
    const undo = pin.element.querySelector<HTMLButtonElement>(".pinwrap .pin-undo");
    expect(undo?.textContent).toBe("↶");
    undo?.click();
    expect(calls.undo).toBe(1);
  });

  it("with no action: Undo is disabled and titled nothing to undo", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()), null);
    const undo = pin.element.querySelector<HTMLButtonElement>(".pin-undo");
    expect(undo?.disabled).toBe(true);
    expect(undo?.title).toBe("Nothing to undo");
  });

  it("with one action: Undo is enabled and titled with the action label", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()), "Known");
    const undo = pin.element.querySelector<HTMLButtonElement>(".pin-undo");
    expect(undo?.disabled).toBe(false);
    expect(undo?.title).toBe("Undo: Known");
  });

  it("refreshUndo redraws Undo when the record changes, with no menu to open", async () => {
    let last: string | null = null;
    const pin = await mountPin(parent, new PinPositionStore(fakeArea()), {
      lastAction: () => last,
      onUndo: () => undefined,
    });
    pins.push(pin);
    expect(pin.element.querySelector<HTMLButtonElement>(".pin-undo")?.disabled).toBe(true);
    last = "Focus on";
    pin.refreshUndo();
    const undo = pin.element.querySelector<HTMLButtonElement>(".pin-undo");
    expect(undo?.disabled).toBe(false);
    expect(undo?.title).toBe("Undo: Focus on");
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
    pin.element.querySelector<HTMLButtonElement>(".pin-undo")?.click();
    const undo = pin.element.querySelector<HTMLButtonElement>(".pin-undo");
    expect(undo?.disabled).toBe(true);
  });

  it("the mascot press calls onMascot; the collapsed icon expands the pin and calls onIconOpen", async () => {
    const calls = { mascot: 0, open: 0 };
    const { pin } = await mount(new PinPositionStore(fakeArea()), "Known", {
      onMascot: () => {
        calls.mascot += 1;
      },
      onIconOpen: () => {
        calls.open += 1;
      },
    });
    pin.element.querySelector<HTMLButtonElement>(".pinwrap .pinbtn")?.click();
    expect(calls).toEqual({ mascot: 1, open: 0 });
    pin.collapse();
    pin.element.querySelector<HTMLButtonElement>(".pinhandle .pinbtn")?.click();
    expect(calls).toEqual({ mascot: 1, open: 1 });
    expect(pin.collapsed).toBe(false);
  });

  it("collapse and the icon press made while the stored position is still loading open the card", async () => {
    let finishLoad: (items: Record<string, unknown>) => void = () => {};
    const area: StorageArea = {
      get: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          finishLoad = resolve;
        }),
      async set() {},
      async remove() {},
    };
    const onIconOpen = vi.fn();
    const mounting = mountPin(parent, new PinPositionStore(area), {
      lastAction: () => null,
      onUndo: () => {},
      onIconOpen,
    });
    // The read is still pending: the bar's collapse button, then the collapsed icon, are pressed.
    parent.querySelector<HTMLButtonElement>(".pinwrap .x")?.click();
    parent.querySelector<HTMLButtonElement>(".pinhandle .pinbtn")?.click();
    expect(onIconOpen).toHaveBeenCalledTimes(1);
    finishLoad({});
    const pin = await mounting;
    pins.push(pin);
    expect(pin.collapsed).toBe(false);
  });

  it("a mascot press made while the stored position is still loading calls onMascot once", async () => {
    let finishLoad: (items: Record<string, unknown>) => void = () => {};
    const area: StorageArea = {
      get: () =>
        new Promise<Record<string, unknown>>((resolve) => {
          finishLoad = resolve;
        }),
      async set() {},
      async remove() {},
    };
    const onMascot = vi.fn();
    const mounting = mountPin(parent, new PinPositionStore(area), {
      lastAction: () => null,
      onUndo: () => {},
      onMascot,
    });
    // The read is still pending: the mascot press is made on the bar that is already drawn.
    parent.querySelector<HTMLButtonElement>(".pinwrap .pinbtn")?.click();
    expect(onMascot).toHaveBeenCalledTimes(1);
    finishLoad({});
    const pin = await mounting;
    pins.push(pin);
    expect(onMascot).toHaveBeenCalledTimes(1);
  });

  it("the connection dot reads Core connected, and Server down when the core is unreachable", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    const dot = () => pin.element.querySelector<HTMLElement>(".pin-conn");
    expect(dot()?.getAttribute("aria-label")).toBe("Core connected");
    expect(dot()?.classList.contains("down")).toBe(false);
    pin.setPage({ newCount: null, focusOn: false, serverDown: true });
    expect(dot()?.getAttribute("aria-label")).toBe("Server down");
    expect(dot()?.classList.contains("down")).toBe(true);
  });

  it("draws no scan text or scan buttons on the bar: the card shows the scan", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    pin.setStatus({ status: "running", chunk: 2, total: 5, provider: "local", model: "m1" });
    expect(pin.element.querySelector(".scan-status, .scan-model, .menu-scan, .menu-stop")).toBeNull();
  });

  it("exposes the scan status on the bar root as data-scan", async () => {
    const { pin } = await mount(new PinPositionStore(fakeArea()));
    expect(pin.element.getAttribute("data-scan")).toBe("idle");
    pin.setStatus({ status: "running", chunk: 2, total: 5 });
    expect(pin.element.getAttribute("data-scan")).toBe("running");
    pin.setStatus({ status: "done" });
    expect(pin.element.getAttribute("data-scan")).toBe("done");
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

  it("the bar has no exam entry: exam mode is switched on the card, so the pin sends nothing", async () => {
    const pin = await mount();
    expect(pin.element.querySelector(".menu-exam-mode")).toBeNull();
    pin.element.querySelector<HTMLButtonElement>(".pinwrap .pinbtn")?.click();
    expect(exam.toggles).toEqual([]);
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

  it("shows the new count for 5 and 6 new concepts, with the alert", async () => {
    const pin = await mount();
    pin.setPage({ newCount: 5, focusOn: false, serverDown: false });
    expect(countText(pin)).toBe("5 new");
    expect(mascot(pin)?.classList.contains("alert")).toBe(true);
    pin.setPage({ newCount: 6, focusOn: false, serverDown: false });
    expect(countText(pin)).toBe("6 new");
    expect(mascot(pin)?.classList.contains("alert")).toBe(true);
  });

  it("shows the plain name, not a count, while newCount is null", async () => {
    const pin = await mount();
    pin.setPage({ newCount: 5, focusOn: false, serverDown: false });
    pin.setPage({ newCount: null, focusOn: false, serverDown: false });
    expect(countText(pin)).toBe("kata");
    expect(mascot(pin)?.classList.contains("alert")).toBe(false);
  });

  it("draws the cross as a close mark, not a minus sign", async () => {
    const pin = await mount();
    const close = pin.element.querySelector<HTMLButtonElement>('.pinwrap button[aria-label="Collapse pin"]');
    expect(close?.textContent).toBe("✕");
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
