import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followLastAction, syncWordStates } from "../src/highlight";
import { type Pin, mountPin } from "../src/ui/card/pin";
import { PinPositionStore } from "../src/ui/card/pinPosition";
import { type LastAction, createLastActionStore } from "../src/ui/undo";
import type { StorageArea } from "../src/tokenStore";

vi.mock("../src/examModeContent", () => ({
  contentExamMode: () => ({
    isOn: () => false,
    subscribe: () => () => undefined,
  }),
  toggleExamMode: () => undefined,
}));

/** In-memory chrome.storage.local stand-in. */
function fakeArea(): StorageArea {
  const data: Record<string, unknown> = {};
  return {
    async get(key) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items) {
      Object.assign(data, items);
    },
    async remove(key) {
      delete data[key];
    },
  };
}

const action = (label: string, conceptId: number): LastAction => ({
  label,
  changes: [{ conceptId, previous: "new" }],
});

describe("LastActionStore.subscribe", () => {
  it("fires on record, take and seed", () => {
    const store = createLastActionStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.record(action("Known", 1));
    store.take();
    store.seed(1, "known");
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it("seedAll fires once for the whole batch and not at all for an empty one", () => {
    const store = createLastActionStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.seedAll([
      { conceptId: 1, state: "known" },
      { conceptId: 2, state: "learning" },
    ]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.stateOf(2)).toBe("learning");
    store.seedAll([]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("followLastAction refreshes the pin and sets the word marks on each change", () => {
    document.body.innerHTML = '<span class="hl" data-kata-concept="5" data-state="new"></span>';
    const store = createLastActionStore();
    const refreshUndo = vi.fn();
    const unsubscribe = followLastAction(store, document, refreshUndo);
    store.seed(5, "known");
    expect(refreshUndo).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".hl")?.getAttribute("data-state")).toBe("known");
    unsubscribe();
    store.seed(5, "learning");
    expect(refreshUndo).toHaveBeenCalledTimes(1);
    document.body.replaceChildren();
  });

  it("does not fire for an empty change list, which is not an action", () => {
    const store = createLastActionStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.record({ label: "Nothing", changes: [] });
    expect(listener).not.toHaveBeenCalled();
  });

  it("stops after the returned unsubscribe runs", () => {
    const store = createLastActionStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.seed(1, "learning");
    expect(listener).not.toHaveBeenCalled();
  });
});

describe("syncWordStates", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("sets each word span to the store state of its concept and leaves other spans alone", () => {
    document.body.innerHTML =
      '<span class="hl" data-kata-concept="7" data-state="new"></span>' +
      '<span class="hl" data-kata-concept="8" data-state="learning"></span>';
    const store = createLastActionStore();
    store.seed(7, "known");
    syncWordStates(document, (id) => store.stateOf(id));
    const spans = document.querySelectorAll<HTMLElement>(".hl");
    expect(spans[0]?.getAttribute("data-state")).toBe("known");
    expect(spans[1]?.getAttribute("data-state")).toBe("learning");
  });
});

describe("pin Undo through the store", () => {
  let parent: HTMLElement;
  let pins: Pin[];

  beforeEach(() => {
    parent = document.createElement("div");
    document.body.append(parent);
    pins = [];
    Object.defineProperty(Element.prototype, "setPointerCapture", { value: vi.fn(), configurable: true });
  });

  afterEach(() => {
    for (const pin of pins) pin.dispose();
    parent.remove();
    delete (Element.prototype as Partial<Element>).setPointerCapture;
  });

  it("collapsed pin shows Undo when there is a last action", async () => {
    const store = createLastActionStore();
    const pin = await mountPin(parent, new PinPositionStore(fakeArea()), {
      lastAction: () => store.current()?.label ?? null,
      onUndo: () => undefined,
    });
    pins.push(pin);
    pin.collapse();
    expect(pin.element.querySelector(".pinhandle .pin-undo")).toBeNull();
    store.record(action("Known", 1));
    pin.refreshUndo();
    expect(pin.element.querySelector(".pinhandle .pin-undo")).not.toBeNull();
  });

  it("a menu change in the store redraws Undo at once, with the pin collapsed", async () => {
    const store = createLastActionStore();
    const pin = await mountPin(parent, new PinPositionStore(fakeArea()), {
      lastAction: () => store.current()?.label ?? null,
      onUndo: () => undefined,
    });
    pins.push(pin);
    pin.collapse();
    followLastAction(store, document, () => pin.refreshUndo());
    store.record(action("Known", 1));
    expect(pin.element.querySelector(".pinhandle .pin-undo")).not.toBeNull();
    store.take();
    expect(pin.element.querySelector(".pinhandle .pin-undo")).toBeNull();
  });

  it("after Undo the word marks of the concept match the store again", () => {
    document.body.innerHTML = '<span class="hl" data-kata-concept="3" data-state="known"></span>';
    const store = createLastActionStore();
    followLastAction(store, document, () => undefined);
    store.seed(3, "new");
    store.record(action("Known", 3));
    store.seed(3, "known");
    expect(document.querySelector(".hl")?.getAttribute("data-state")).toBe("known");
    store.take();
    expect(document.querySelector(".hl")?.getAttribute("data-state")).toBe("new");
    document.body.replaceChildren();
  });
});
