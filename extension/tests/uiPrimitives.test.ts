// @ts-nocheck
import { queryAllDeep, queryDeep } from "./helpers/shadow";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askConfirm, askOverlayConfirm } from "../src/ui/confirm";
import { el } from "../src/ui/dom";
import { createPopover } from "../src/ui/popover";
import { renderWhichOne } from "../src/ui/overlay/whichOne";
import { renderStateMenu } from "../src/ui/stateMenu";
import { failureMessage } from "../src/ui/failureMessages";
import { HL_HOVER_MENU_TEXT, INLINE_PENDING_COPY } from "../src/ui/strings";
import { type Clock, deferCommit } from "../src/ui/undo";

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function key(target: EventTarget, k: string): void {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
}

/** Clock the test moves by hand: advance(ms) runs every timer that is due. */
function manualClock(): Clock & { advance(ms: number): void; pendingCount(): number } {
  let now = 0;
  let nextHandle = 1;
  const timers = new Map<number, { due: number; run: () => void }>();
  return {
    setTimeout(run, ms) {
      const handle = nextHandle++;
      timers.set(handle, { due: now + ms, run });
      return handle;
    },
    clearTimeout(handle) {
      timers.delete(handle);
    },
    advance(ms) {
      now += ms;
      for (const [handle, timer] of [...timers]) {
        if (timer.due <= now && timers.delete(handle)) timer.run();
      }
    },
    pendingCount: () => timers.size,
  };
}

describe("el", () => {
  it("sets text and class without parsing markup", () => {
    const node = el("span", "<b>x</b>", "cls");
    expect(node.textContent).toBe("<b>x</b>");
    expect(queryDeep(node, "b")).toBeNull();
    expect(node.className).toBe("cls");
  });
});

describe("renderWhichOne", () => {
  const options = (chooseConcept: () => Promise<void>) => ({
    topicId: 1,
    word: "bank",
    candidates: [{ conceptId: 9, label: "river bank" }],
    client: { chooseConcept: vi.fn(chooseConcept) },
    onPick: vi.fn(),
  });

  it("shows the mapped copy when the choice rejects with a network error", async () => {
    const root = renderWhichOne(options(() => Promise.reject(new Error("Failed to fetch"))));
    queryDeep<HTMLButtonElement>(root, "button.candidate")?.click();
    await flush();
    expect(queryDeep(root, ".note")?.textContent).toBe(failureMessage("network").message);
  });

  it("shows no raw error text when the choice rejects with another error", async () => {
    const root = renderWhichOne(options(() => Promise.reject(new Error("constraint 7 failed"))));
    queryDeep<HTMLButtonElement>(root, "button.candidate")?.click();
    await flush();
    expect(queryDeep(root, ".note")?.textContent).toBe(failureMessage("unknown").message);
  });

  it("ready: lists every candidate as a button, enabled, with no offline copy", () => {
    const root = renderWhichOne({
      ...options(() => Promise.resolve()),
      candidates: [
        { conceptId: 9, label: "river bank" },
        { conceptId: 10, label: "money bank" },
      ],
    });
    const buttons = [...queryAllDeep<HTMLButtonElement>(root, "button.candidate")];
    expect(buttons.map((b) => b.textContent)).toEqual(["river bank", "money bank"]);
    expect(buttons.map((b) => b.disabled)).toEqual([false, false]);
    expect(queryDeep(root, ".offline")).toBeNull();
  });

  it("empty: draws no candidate button", () => {
    const root = renderWhichOne({ ...options(() => Promise.resolve()), candidates: [] });
    expect(queryDeep(root, "button.candidate")).toBeNull();
    expect(queryDeep(root, ".offline")).toBeNull();
  });

  it("offline: shows the offline copy in place of the list", () => {
    const root = renderWhichOne({ ...options(() => Promise.resolve()), offline: true });
    expect(queryDeep(root, ".offline")?.textContent).toBe(HL_HOVER_MENU_TEXT.offline);
    expect(queryDeep(root, "button.candidate")).toBeNull();
  });

  it("loading: disables the candidates and sets aria-busy while a pick is saved", async () => {
    let finish: () => void = () => {};
    const root = renderWhichOne(options(() => new Promise<void>((resolve) => (finish = resolve))));
    queryDeep<HTMLButtonElement>(root, "button.candidate")?.click();
    await flush();
    expect(queryDeep<HTMLButtonElement>(root, "button.candidate")?.disabled).toBe(true);
    expect(queryDeep(root, "ul.candidates")?.getAttribute("aria-busy")).toBe("true");
    finish();
    await flush();
    expect(queryDeep<HTMLButtonElement>(root, "button.candidate")?.disabled).toBe(false);
    expect(queryDeep(root, "ul.candidates")?.hasAttribute("aria-busy")).toBe(false);
  });
});

describe("renderStateMenu", () => {
  it("renders New, Learning, Known in order and marks the current state", () => {
    const menu = renderStateMenu("learning", vi.fn());
    const buttons = [...queryAllDeep(menu, "button")];
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["New", "Learning", "Known"]);
    expect(buttons.map((b) => b.getAttribute("title"))).toEqual(["New", "Learning", "Known"]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
  });

  it("draws each state as an aria-hidden icon with no visible text", () => {
    const menu = renderStateMenu(null, vi.fn());
    const buttons = [...queryAllDeep(menu, "button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["", "", ""]);
    expect(buttons.map((b) => b.querySelector("svg")?.getAttribute("aria-hidden"))).toEqual(["true", "true", "true"]);
  });

  it("marks no state when current is null and passes the chosen state on click", () => {
    const onChoose = vi.fn();
    const menu = renderStateMenu(null, onChoose);
    const buttons = [...queryAllDeep(menu, "button")];
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "false"]);
    buttons[2].click();
    expect(onChoose).toHaveBeenCalledWith("known");
  });

  it("shows the message when the chosen state rejects", async () => {
    const onChoose = vi.fn(() => Promise.reject(new Error("Failed to fetch")));
    const menu = renderStateMenu(null, onChoose);
    queryDeep<HTMLButtonElement>(menu, "button")?.click();
    await flush();
    expect(queryDeep(menu, ".note")?.textContent).toBe(failureMessage("network").message);
  });

  it("shows no raw error text when the chosen state rejects with another error", async () => {
    const menu = renderStateMenu(null, () => Promise.reject(new Error("db row 42 locked")));
    queryDeep<HTMLButtonElement>(menu, "button")?.click();
    await flush();
    expect(queryDeep(menu, ".note")?.textContent).toBe(failureMessage("unknown").message);
  });

  it("ignores the error of a click that a later click superseded", async () => {
    let rejectSlow: (err: Error) => void = () => {};
    const onChoose = vi.fn((state: string) =>
      state === "known"
        ? new Promise<void>((_, reject) => {
            rejectSlow = reject;
          })
        : Promise.resolve(),
    );
    const menu = renderStateMenu(null, onChoose);
    const buttons = [...queryAllDeep<HTMLButtonElement>(menu, "button")];
    buttons[2].click();
    buttons[0].click();
    await flush();
    rejectSlow(new Error("save failed"));
    await flush();
    expect(queryDeep(menu, ".note")?.textContent).toBe("");
  });
});

describe("askConfirm", () => {
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(() => {
    host.remove();
  });

  it("resolves true on confirm and removes its box", async () => {
    const result = askConfirm(host, { message: "Delete course?", confirmLabel: "Delete" });
    queryDeep<HTMLButtonElement>(host, ".confirm-yes")?.click();
    await expect(result).resolves.toBe(true);
    expect(queryDeep(host, ".confirm")).toBeNull();
  });

  it("resolves false on cancel and removes its box", async () => {
    const result = askConfirm(host, { message: "Ignore concept?", confirmLabel: "Ignore" });
    expect(queryDeep(host, ".confirm-message")?.textContent).toBe("Ignore concept?");
    queryDeep<HTMLButtonElement>(host, ".confirm-no")?.click();
    await expect(result).resolves.toBe(false);
    expect(queryDeep(host, ".confirm")).toBeNull();
  });

  it("renders a Web Awesome dialog with wa-button confirm and cancel", () => {
    void askConfirm(host, { message: "Delete course?", confirmLabel: "Delete" });
    expect(host.querySelector("wa-dialog")).not.toBeNull();
    expect(host.querySelector("wa-button.confirm-yes")?.textContent).toBe("Delete");
    expect(host.querySelector("wa-button.confirm-no")?.textContent).toBe(INLINE_PENDING_COPY.cancel);
  });

  it("labels the default cancel button from INLINE_PENDING_COPY.cancel", () => {
    void askConfirm(host, { message: "Delete course?", confirmLabel: "Delete" });
    expect(queryDeep(host, ".confirm-no")?.textContent).toBe(INLINE_PENDING_COPY.cancel);
  });

  it("labels the cancel button with the given cancelLabel", () => {
    void askConfirm(host, { message: "Delete course?", confirmLabel: "Delete", cancelLabel: "Keep" });
    expect(queryDeep(host, ".confirm-no")?.textContent).toBe("Keep");
  });

  it("resolves false and removes its box when the dialog hides", async () => {
    const result = askConfirm(host, { message: "Delete course?", confirmLabel: "Delete" });
    host.querySelector("wa-dialog")?.dispatchEvent(new Event("wa-hide"));
    await expect(result).resolves.toBe(false);
    expect(host.querySelector(".confirm")).toBeNull();
  });
});

describe("askOverlayConfirm", () => {
  let host: HTMLElement;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
  });

  afterEach(() => {
    host.remove();
  });

  it("renders plain buttons with no wa-* element on the page overlay", () => {
    void askOverlayConfirm(host, { message: "Delete course?", confirmLabel: "Delete" });
    expect(host.querySelector("button.confirm-yes")?.textContent).toBe("Delete");
    expect(host.querySelector("[class*='wa-'], wa-dialog, wa-button")).toBeNull();
  });

  it("resolves true on confirm and removes its box", async () => {
    const result = askOverlayConfirm(host, { message: "Delete course?", confirmLabel: "Delete" });
    host.querySelector<HTMLButtonElement>(".confirm-yes")?.click();
    await expect(result).resolves.toBe(true);
    expect(host.querySelector(".confirm")).toBeNull();
  });
});

describe("deferCommit", () => {
  it("runs commit after the window when not undone", () => {
    const clock = manualClock();
    const commit = vi.fn();
    const pending = deferCommit(commit, 5000, clock);
    clock.advance(4999);
    expect(commit).not.toHaveBeenCalled();
    clock.advance(1);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(pending.pending).toBe(false);
    expect(pending.undo()).toBe(false);
  });

  it("undo cancels the commit and runs once", () => {
    const clock = manualClock();
    const commit = vi.fn();
    const pending = deferCommit(commit, 5000, clock);
    expect(pending.undo()).toBe(true);
    expect(pending.undo()).toBe(false);
    expect(clock.pendingCount()).toBe(0);
    clock.advance(10000);
    expect(commit).not.toHaveBeenCalled();
    expect(clock.pendingCount()).toBe(0);
  });

  it("undo after the timeout does nothing", () => {
    const clock = manualClock();
    const commit = vi.fn();
    const pending = deferCommit(commit, 1000, clock);
    clock.advance(1000);
    expect(pending.undo()).toBe(false);
    expect(commit).toHaveBeenCalledTimes(1);
  });
});

describe("createPopover", () => {
  let anchor: HTMLButtonElement;
  let outside: HTMLButtonElement;

  beforeEach(() => {
    anchor = document.createElement("button");
    outside = document.createElement("button");
    document.body.append(anchor, outside);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    anchor.remove();
    outside.remove();
  });

  it("starts hidden and shows on open", () => {
    const popover = createPopover(anchor, el("p", "details"));
    expect(popover.element.hidden).toBe(true);
    popover.open();
    expect(popover.isOpen).toBe(true);
    expect(popover.element.hidden).toBe(false);
    popover.close();
  });

  it("closes on Escape", () => {
    const popover = createPopover(anchor, el("p", "details"));
    popover.open();
    key(document, "Escape");
    expect(popover.isOpen).toBe(false);
    expect(popover.element.hidden).toBe(true);
  });

  it("closes on a click outside the popover and anchor", () => {
    const popover = createPopover(anchor, el("p", "details"));
    document.body.append(popover.element);
    popover.open();
    outside.click();
    expect(popover.isOpen).toBe(false);
    popover.element.remove();
  });

  it("stays open on a click inside the popover or on the anchor", () => {
    const popover = createPopover(anchor, el("p", "details"));
    document.body.append(popover.element);
    popover.open();
    queryDeep(popover.element, "p")?.click();
    anchor.click();
    expect(popover.isOpen).toBe(true);
    popover.close();
    popover.element.remove();
  });

  it("stays open on a click inside the popover when the popover lives in a shadow root", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    const popover = createPopover(anchor, el("p", "details"));
    shadow.append(popover.element);
    popover.open();
    popover.element.querySelector("p")?.click();
    expect(popover.isOpen).toBe(true);
    popover.close();
    host.remove();
  });

  it("closes on a click outside when the popover lives in a shadow root", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const shadow = host.attachShadow({ mode: "open" });
    const popover = createPopover(anchor, el("p", "details"));
    shadow.append(popover.element);
    popover.open();
    outside.click();
    expect(popover.isOpen).toBe(false);
    host.remove();
  });

  it("removes its document listeners on close", () => {
    const popover = createPopover(anchor, el("p", "details"));
    const add = vi.spyOn(document, "addEventListener");
    const remove = vi.spyOn(document, "removeEventListener");
    popover.open();
    try {
      const keydown = add.mock.calls.find((c) => c[0] === "keydown")?.[1];
      const mousedown = add.mock.calls.find((c) => c[0] === "mousedown")?.[1];
      const click = add.mock.calls.find((c) => c[0] === "click")?.[1];
      popover.close();
      expect(remove).toHaveBeenCalledWith("keydown", keydown);
      expect(remove).toHaveBeenCalledWith("mousedown", mousedown, true);
      expect(remove).toHaveBeenCalledWith("click", click, true);
    } finally {
      popover.close();
    }
  });
});
