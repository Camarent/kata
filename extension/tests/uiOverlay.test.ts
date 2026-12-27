// @ts-nocheck
import { queryAllDeep, queryDeep } from "./helpers/shadow";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  blockBulkRow,
  type ConceptAction,
  renderBlockMenu,
  renderConceptActions,
  sharedReviewState,
} from "../src/ui/overlay/blockMenu";
import { mountCardHost } from "../src/cardHost";
import { mountFloatingUi } from "../src/content";
import { placeBelow } from "../src/overlayActions";
import { hideExamUnreadable, showExamUnreadable } from "../src/ui/overlay/examModeUnreadable";
import { OVERLAY_HOST_ID } from "../src/ui/overlay/shadowHost";
import type { StorageChangeSource } from "../src/examMode";
import { SETTINGS_KEYS } from "../src/settingsStore";
import type { StorageArea } from "../src/tokenStore";
import { type ImageMenuActions, renderImageMenu } from "../src/ui/overlay/imageMenu";
import { renderListPicker } from "../src/ui/overlay/listPicker";
import {
  IMAGE_PIN_PENDING_COPY,
  TEXT_BLOCK_MENU,
  TEXT_IMAGE_PIN_MENU,
  TEXT_LIST_PICKER,
  TEXT_PIN,
  TEXT_REVIEW,
} from "../src/ui/strings";
import type { Clock } from "../src/ui/undo";

const STATES = ["empty", "loading", "error", "offline"] as const;

/** Timer source a test fires by hand. */
function fakeClock(): Clock & { fire(): void; pendingCount(): number } {
  const timers = new Map<number, () => void>();
  let next = 1;
  return {
    setTimeout(run) {
      const handle = next++;
      timers.set(handle, run);
      return handle;
    },
    clearTimeout(handle) {
      timers.delete(handle);
    },
    fire() {
      const runs = [...timers.values()];
      timers.clear();
      for (const run of runs) run();
    },
    pendingCount: () => timers.size,
  };
}

/** Lets the confirm promise settle. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function buttonLabels(root: HTMLElement): string[] {
  return [...queryAllDeep(root, "button")].map((b) => b.textContent ?? "");
}

function statusText(root: HTMLElement): string {
  return queryDeep(root, ".menu-status")?.textContent ?? "";
}

describe("card host focus mode", () => {
  const noReply = (): Promise<unknown> => Promise.resolve(undefined);
  const cardShadow = (): ShadowRoot | null | undefined => document.getElementById("kata-card-host")?.shadowRoot;

  it("writes the end time when the card turns focus on", () => {
    const onFocusWrite = vi.fn();
    const cards = mountCardHost(document, { sendMessage: noReply }, { onFocusWrite });
    try {
      cards.open();
      cardShadow()?.querySelector<HTMLButtonElement>(".focus")?.click();
      cardShadow()?.querySelector<HTMLButtonElement>(".turn-on")?.click();
      expect(onFocusWrite).toHaveBeenCalledWith(expect.any(Number));
    } finally {
      cards.dispose();
    }
  });

  it("shows focus on from a stored end time still in the future, and off once it has passed", () => {
    const cards = mountCardHost(document, { sendMessage: noReply }, { focusEnds: Date.now() + 3_600_000 });
    try {
      cards.open();
      expect(cardShadow()?.querySelector(".focus.on")).not.toBeNull();
      cards.setFocusEnds(Date.now() - 1);
      expect(cardShadow()?.querySelector(".focus.on")).toBeNull();
    } finally {
      cards.dispose();
    }
  });

  it.each([
    ["no earlier value", null],
    ["an earlier stored end time", Date.now() - 1_000],
  ])("Undo of turning focus on writes back %s", (_label, earlier) => {
    const onFocusWrite = vi.fn();
    const onUndoable = vi.fn();
    const cards = mountCardHost(document, { sendMessage: noReply }, { focusEnds: earlier, onFocusWrite, onUndoable });
    try {
      cards.open();
      cardShadow()?.querySelector<HTMLButtonElement>(".focus")?.click();
      cardShadow()?.querySelector<HTMLButtonElement>(".turn-on")?.click();
      expect(onFocusWrite).toHaveBeenLastCalledWith(expect.any(Number));
      const undo = onUndoable.mock.calls.find(([arg]) => typeof arg === "function")?.[0];
      expect(typeof undo).toBe("function");
      (undo as () => void)();
      expect(onFocusWrite).toHaveBeenLastCalledWith(earlier);
    } finally {
      cards.dispose();
    }
  });
});

describe("card host theme", () => {
  const noReply = (): Promise<unknown> => Promise.resolve(undefined);

  it("writes the plugin theme setting to the card host as data-theme", () => {
    const cards = mountCardHost(document, { sendMessage: noReply }, { theme: "dark" });
    try {
      expect(document.getElementById("kata-card-host")?.getAttribute("data-theme")).toBe("dark");
    } finally {
      cards.dispose();
    }
  });

  it("writes light for a light plugin setting, whatever the page's colour scheme", () => {
    const cards = mountCardHost(document, { sendMessage: noReply }, { theme: "light" });
    try {
      expect(document.getElementById("kata-card-host")?.getAttribute("data-theme")).toBe("light");
    } finally {
      cards.dispose();
    }
  });

  it("sets no data-theme when no theme is given, so the page's colour scheme decides", () => {
    const cards = mountCardHost(document, { sendMessage: noReply });
    try {
      expect(document.getElementById("kata-card-host")?.hasAttribute("data-theme")).toBe(false);
    } finally {
      cards.dispose();
    }
  });
});

describe("floating UI theme", () => {
  const noReply = (): Promise<unknown> => Promise.resolve(undefined);

  it("follows a change of the plugin theme setting without a reload", async () => {
    const stored = new Map<string, unknown>([[SETTINGS_KEYS.theme, "light"]]);
    const area: StorageArea = {
      get: (key) => Promise.resolve({ [key]: stored.get(key) }),
      set: (items) => {
        for (const [key, value] of Object.entries(items)) stored.set(key, value);
        return Promise.resolve();
      },
      remove: (key) => {
        stored.delete(key);
        return Promise.resolve();
      },
    };
    const listeners: Array<(changes: Record<string, { newValue?: unknown }>) => void> = [];
    const changes: StorageChangeSource = { addListener: (listener) => void listeners.push(listener) };
    const ui = await mountFloatingUi(document, area, { sendMessage: noReply }, undefined, undefined, changes);
    try {
      const host = (): Element | null => document.getElementById("kata-card-host");
      expect(host()?.getAttribute("data-theme")).toBe("light");

      stored.set(SETTINGS_KEYS.theme, "dark");
      for (const listener of listeners) listener({ [SETTINGS_KEYS.theme]: { newValue: "dark" } });
      await flush();
      expect(host()?.getAttribute("data-theme")).toBe("dark");

      stored.set(SETTINGS_KEYS.theme, "light");
      for (const listener of listeners) listener({ "kata.other": { newValue: 1 } });
      await flush();
      expect(host()?.getAttribute("data-theme")).toBe("dark");
    } finally {
      ui.dispose();
    }
  });

  it("follows a change of the stored focus end time in another context without a reload", async () => {
    const stored = new Map<string, unknown>([[SETTINGS_KEYS.focusEndsAt, null]]);
    const area: StorageArea = {
      get: (key) => Promise.resolve({ [key]: stored.get(key) }),
      set: (items) => {
        for (const [key, value] of Object.entries(items)) stored.set(key, value);
        return Promise.resolve();
      },
      remove: (key) => {
        stored.delete(key);
        return Promise.resolve();
      },
    };
    const listeners: Array<(changes: Record<string, { newValue?: unknown }>) => void> = [];
    const changes: StorageChangeSource = { addListener: (listener) => void listeners.push(listener) };
    const ui = await mountFloatingUi(document, area, { sendMessage: noReply }, undefined, undefined, changes);
    try {
      ui.cards.open();
      const focusOn = (): Element | null | undefined => document.getElementById("kata-card-host")?.shadowRoot?.querySelector(".focus.on");
      expect(focusOn()).toBeNull();

      stored.set(SETTINGS_KEYS.focusEndsAt, Date.now() + 3_600_000);
      for (const listener of listeners) listener({ [SETTINGS_KEYS.focusEndsAt]: { newValue: stored.get(SETTINGS_KEYS.focusEndsAt) } });
      await flush();
      expect(focusOn()).not.toBeNull();

      stored.set(SETTINGS_KEYS.focusEndsAt, null);
      for (const listener of listeners) listener({ [SETTINGS_KEYS.focusEndsAt]: { newValue: null } });
      await flush();
      expect(focusOn()).toBeNull();
    } finally {
      ui.dispose();
    }
  });
});

describe("float placement under a block", () => {
  // A block, its section quiz pin and a menu in one shadow root; the rects are stubbed (jsdom has no layout).
  const rectOf = (top: number, bottom: number): DOMRect =>
    ({ top, bottom, left: 0, right: 200, width: 200, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  const setup = (pinRect: DOMRect): { block: HTMLElement; menu: HTMLElement; host: HTMLElement } => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = host.attachShadow({ mode: "open" });
    const block = document.createElement("p");
    block.getBoundingClientRect = () => rectOf(50, 100);
    const pin = document.createElement("div");
    pin.className = "kata-quiz-pin";
    pin.getBoundingClientRect = () => pinRect;
    const menu = document.createElement("div");
    menu.getBoundingClientRect = () => rectOf(110, 300);
    root.append(block, pin, menu);
    return { block, menu, host };
  };

  it("moves the menu below a quiz pin it would cover: top is the pin bottom plus 8", () => {
    const { block, menu, host } = setup(rectOf(120, 150));
    placeBelow(menu, block);
    expect(menu.style.top).toBe("158px");
    host.remove();
  });

  it("leaves the menu under its block when no quiz pin is covered", () => {
    const { block, menu, host } = setup(rectOf(500, 540));
    placeBelow(menu, block);
    expect(menu.style.top).toBe("100px");
    host.remove();
  });

  it("pulls the menu left so its right edge stays inside the window: left is window width minus menu width", () => {
    const { block, menu, host } = setup(rectOf(500, 540));
    block.getBoundingClientRect = () => ({ ...rectOf(50, 100), left: 900, right: 1000 }) as DOMRect;
    placeBelow(menu, block);
    expect(menu.style.left).toBe(`${window.innerWidth - 200}px`);
    host.remove();
  });

  it("keeps the menu's left edge at 0 or more when its block starts left of the window", () => {
    const { block, menu, host } = setup(rectOf(500, 540));
    block.getBoundingClientRect = () => ({ ...rectOf(50, 100), left: -40, right: 160 }) as DOMRect;
    placeBelow(menu, block);
    expect(menu.style.left).toBe("0px");
    host.remove();
  });
});

describe("block menu", () => {
  it("renders the inventory heading and notes, and no bulk row by itself", () => {
    const menu = renderBlockMenu(document, "ready");
    expect(queryDeep(menu, "h2")?.textContent).toBe(TEXT_BLOCK_MENU[5]);
    const notes = [...queryAllDeep(menu, ".menu-note")].map((p) => p.textContent);
    expect(notes).toEqual([TEXT_BLOCK_MENU[6]]);
    expect(statusText(menu)).toBe("");
    expect(queryDeep(menu, ".block-bulk")).toBeNull();
  });

  it.each(["empty", "error", "offline"] as const)("%s state shows its line", (state) => {
    const menu = renderBlockMenu(document, state);
    const expected = { empty: TEXT_REVIEW[19], error: TEXT_REVIEW[20], offline: TEXT_PIN[4] }[state];
    expect(statusText(menu)).toBe(expected);
  });

  it("loading shows no line", () => {
    expect(statusText(renderBlockMenu(document, "loading"))).toBe("");
  });
});

describe("block bulk row", () => {
  it("shows the New, Learning and Known icon buttons, named by aria-label", () => {
    const row = blockBulkRow(document, null, vi.fn());
    expect([...queryAllDeep(row, "button")].map((b) => b.getAttribute("aria-label"))).toEqual(["New", "Learning", "Known"]);
  });

  it("marks the shared state as pressed and passes the picked state to onBulk", () => {
    const onBulk = vi.fn();
    const row = blockBulkRow(document, "learning", onBulk);
    expect(queryDeep(row, 'button[aria-pressed="true"]')?.getAttribute("aria-label")).toBe("Learning");
    queryDeep<HTMLButtonElement>(row, 'button[aria-label="Known"]')?.click();
    expect(onBulk).toHaveBeenCalledWith("known");
  });

  it("shows no pressed button when the block's states differ", () => {
    const row = blockBulkRow(document, sharedReviewState(["known", "new"]), vi.fn());
    expect(queryAllDeep(row, 'button[aria-pressed="true"]')).toHaveLength(0);
    expect(queryAllDeep(row, "button")).toHaveLength(3);
  });

  it("disables every bulk button while the block is loading", () => {
    const onBulk = vi.fn();
    const row = blockBulkRow(document, null, onBulk, true);
    const buttons = [...queryAllDeep<HTMLButtonElement>(row, "button")];
    expect(buttons).toHaveLength(3);
    expect(buttons.every((b) => b.disabled)).toBe(true);
    buttons[0]?.click();
    expect(onBulk).not.toHaveBeenCalled();
  });
});

describe("shared review state", () => {
  it("is the state all items share, and null when they differ or there are none", () => {
    expect(sharedReviewState(["known", "known"])).toBe("known");
    expect(sharedReviewState(["known", "new"])).toBeNull();
    expect(sharedReviewState([])).toBeNull();
  });
});

describe("image pin menu", () => {
  const actions = (): ImageMenuActions => ({ onBulk: vi.fn(), onConcept: vi.fn(), onAddAll: vi.fn() });

  it("renders the inventory heading and note, and no state rows without concepts", () => {
    const menu = renderImageMenu(document, "empty", [], actions());
    expect(queryDeep(menu, "h2")?.textContent).toBe(TEXT_IMAGE_PIN_MENU[3]);
    expect(queryDeep(menu, ".menu-note")?.textContent).toBe(TEXT_IMAGE_PIN_MENU[2]);
    expect(queryAllDeep(menu, ".state-button")).toHaveLength(0);
  });

  it.each(STATES.filter((s) => s !== "loading"))("%s state shows its line", (state) => {
    const menu = renderImageMenu(document, state, [], actions());
    const expected = {
      empty: IMAGE_PIN_PENDING_COPY.notRead,
      error: TEXT_IMAGE_PIN_MENU[10],
      offline: TEXT_PIN[4],
    }[state];
    expect(statusText(menu)).toBe(expected);
  });

  it("loading shows no line", () => {
    expect(statusText(renderImageMenu(document, "loading", [], actions()))).toBe("");
  });

  it("loading disables the bulk and concept buttons", () => {
    const concepts = [{ conceptId: 4, label: "SYN", state: "new" }] as const;
    const menu = renderImageMenu(document, "loading", concepts, actions());
    const buttons = [...queryAllDeep<HTMLButtonElement>(menu, ".state-button")];
    expect(buttons).toHaveLength(6);
    expect(buttons.every((b) => b.disabled)).toBe(true);
  });

  it("with concepts, adds the bulk row and one row of state buttons per concept", () => {
    const concepts = [
      { conceptId: 4, label: "SYN", state: "new" },
      { conceptId: 5, label: "ACK", state: "known" },
    ] as const;
    const menu = renderImageMenu(document, "ready", concepts, actions());
    expect(queryAllDeep(menu, ".concept-row")).toHaveLength(2);
    expect(queryAllDeep(menu, ".state-button")).toHaveLength(9);
  });

  it("with concepts, shows the All in this image row with add to list above the list heading", () => {
    const callbacks = actions();
    const concepts = [{ conceptId: 4, label: "SYN", state: "new" }] as const;
    const menu = renderImageMenu(document, "ready", concepts, callbacks);
    const card = queryDeep(menu, ".kata-image-pin-menu");
    const order = [...(card?.children ?? [])].map((child) => child.className || child.tagName);
    expect(order.slice(-3)).toEqual(["block-bulk", "H2", "concept-row"]);
    expect(queryDeep(menu, ".all-in-image")?.textContent).toBe("All in this image");
    queryDeep<HTMLButtonElement>(menu, `button[aria-label="${TEXT_IMAGE_PIN_MENU[6]}"]`)?.click();
    expect(callbacks.onAddAll).toHaveBeenCalledOnce();
  });

  it("a concept's state button passes its concept id and state to onConcept", () => {
    const callbacks = actions();
    const concepts = [{ conceptId: 4, label: "SYN", state: "new" }] as const;
    const menu = renderImageMenu(document, "ready", concepts, callbacks);
    queryDeep<HTMLButtonElement>(menu, '.concept-row button[aria-label="Learning"]')?.click();
    expect(callbacks.onConcept).toHaveBeenCalledWith(4, "learning");
  });
});

describe("list picker", () => {
  const lists = [
    { name: "Networking basics", count: 5 },
    { name: "Algebra", count: 2 },
  ];

  it("renders the lists as radio rows with counts, then Add, New list and Cancel on the ready state", () => {
    const card = renderListPicker(document, "ready", lists, { onPick: vi.fn(), onNew: vi.fn(), onCancel: vi.fn() });
    expect(queryDeep(card, "h2")?.textContent).toBe(TEXT_LIST_PICKER[0]);
    expect(queryDeep(card, "p")?.textContent).toBe(TEXT_LIST_PICKER[1]);
    const rows = [...queryAllDeep(card, "label.list-row")].map((label) => label.textContent);
    expect(rows).toEqual(["Networking basics (5)", "Algebra (2)"]);
    expect(queryAllDeep<HTMLInputElement>(card, "input[type=radio]").length).toBe(2);
    expect(buttonLabels(card)).toEqual([TEXT_LIST_PICKER[4], TEXT_LIST_PICKER[3], TEXT_LIST_PICKER[5]]);
    expect(statusText(card)).toBe("");
  });

  it("Add stays off until a list is chosen, then confirms that list", async () => {
    const onPick = vi.fn();
    const card = renderListPicker(document, "ready", lists, { onPick, onCancel: vi.fn() });
    const add = queryDeep<HTMLButtonElement>(card, ".list-picker-add");
    expect(add?.disabled).toBe(true);
    const radios = queryAllDeep<HTMLInputElement>(card, "input[type=radio]");
    radios[1].click();
    await flush();
    expect(queryDeep<HTMLButtonElement>(card, ".list-picker-add")?.disabled).toBe(false);
    add?.click();
    add?.click();
    expect(onPick).toHaveBeenCalledWith("Algebra");
  });

  it("empty state shows the no-lists line and no list rows", () => {
    const card = renderListPicker(document, "empty", lists, { onPick: vi.fn(), onNew: vi.fn(), onCancel: vi.fn() });
    expect(statusText(card)).toBe(TEXT_LIST_PICKER[2]);
    expect(queryAllDeep(card, "label.list-row").length).toBe(0);
    expect(buttonLabels(card)).toEqual([TEXT_LIST_PICKER[4], TEXT_LIST_PICKER[3], TEXT_LIST_PICKER[5]]);
  });

  it("error state shows the load failure line", () => {
    const card = renderListPicker(document, "error", [], { onPick: vi.fn(), onNew: vi.fn(), onCancel: vi.fn() });
    expect(statusText(card)).toBe(TEXT_LIST_PICKER[6]);
  });

  it("offline state shows the server line", () => {
    const card = renderListPicker(document, "offline", [], { onPick: vi.fn(), onNew: vi.fn(), onCancel: vi.fn() });
    expect(statusText(card)).toBe(TEXT_PIN[4]);
  });

  it("loading disables New list and shows no lists", () => {
    const card = renderListPicker(document, "loading", lists, { onPick: vi.fn(), onNew: vi.fn(), onCancel: vi.fn() });
    expect(buttonLabels(card)).toEqual([TEXT_LIST_PICKER[4], TEXT_LIST_PICKER[3], TEXT_LIST_PICKER[5]]);
    expect(queryDeep<HTMLButtonElement>(card, ".list-picker-new")?.disabled).toBe(true);
    expect(statusText(card)).toBe("");
  });

  it("hides New list when no onNew is wired, keeping the picks and Cancel", () => {
    const card = renderListPicker(document, "ready", lists, { onPick: vi.fn(), onCancel: vi.fn() });
    expect(buttonLabels(card)).toEqual([TEXT_LIST_PICKER[4], TEXT_LIST_PICKER[5]]);
    expect(queryDeep(card, ".list-picker-new")).toBeNull();
  });

  it("buttons call onPick (through Add), onNew and onCancel", async () => {
    const actions = { onPick: vi.fn(), onNew: vi.fn(), onCancel: vi.fn() };
    const card = renderListPicker(document, "ready", lists, actions);
    queryAllDeep<HTMLInputElement>(card, "input[type=radio]")[1].click();
    await flush();
    queryDeep<HTMLButtonElement>(card, ".list-picker-add")?.click();
    queryDeep<HTMLButtonElement>(card, ".list-picker-new")?.click();
    queryDeep<HTMLButtonElement>(card, ".list-picker-cancel")?.click();
    expect(actions.onPick).toHaveBeenCalledWith("Algebra");
    expect(actions.onNew).toHaveBeenCalledTimes(1);
    expect(actions.onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("concept Delete and Ignore", () => {
  /** Clicks the action, then confirms or cancels the confirm box. */
  async function clickAction(box: HTMLElement, cls: string, confirm: boolean): Promise<void> {
    queryDeep<HTMLButtonElement>(box, cls)?.click();
    await flush();
    queryDeep<HTMLButtonElement>(box, confirm ? ".confirm-yes" : ".confirm-no")?.click();
    await flush();
  }

  it.each([
    [".concept-delete", "delete", TEXT_REVIEW[29]],
    [".concept-ignore", "ignore", TEXT_REVIEW[30]],
  ] as const)("%s asks confirm first, then commits after the window with no Undo button", async (cls, action: ConceptAction, yes) => {
    const clock = fakeClock();
    const onCommit = vi.fn();
    const box = renderConceptActions(document, { windowMs: 5000, clock, onCommit });
    queryDeep<HTMLButtonElement>(box, cls)?.click();
    await flush();
    expect(queryDeep(box, ".confirm-message")).not.toBeNull();
    expect(queryDeep(box, ".confirm-yes")?.textContent).toBe(yes);
    queryDeep<HTMLButtonElement>(box, ".confirm-yes")?.click();
    await flush();
    expect(onCommit).not.toHaveBeenCalled();
    expect(queryAllDeep(box, ".concept-undo")).toHaveLength(0);
    clock.fire();
    expect(onCommit).toHaveBeenCalledWith(action);
  });

  it("Cancel in the confirm keeps the concept and offers no Undo", async () => {
    const clock = fakeClock();
    const onCommit = vi.fn();
    const box = renderConceptActions(document, { windowMs: 5000, clock, onCommit });
    await clickAction(box, ".concept-ignore", false);
    expect(queryDeep(box, ".concept-undo")).toBeNull();
    expect(clock.pendingCount()).toBe(0);
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("exam unreadable notice", () => {
  afterEach(() => {
    hideExamUnreadable(document);
    document.getElementById(OVERLAY_HOST_ID)?.remove();
  });

  it("renders the theme class with no inline style, and a second show adds no second notice", () => {
    showExamUnreadable(document);
    showExamUnreadable(document);
    const notices = queryAllDeep(document, "#kata-exam-unreadable");
    expect(notices).toHaveLength(1);
    expect(notices[0]?.classList.contains("kata-exam-unreadable")).toBe(true);
    expect(notices[0]?.style.cssText).toBe("");
  });

  it("hide removes the notice", () => {
    showExamUnreadable(document);
    hideExamUnreadable(document);
    expect(queryDeep(document, "#kata-exam-unreadable")).toBeNull();
  });
});
