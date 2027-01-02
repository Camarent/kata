import { afterEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers, type PanelState } from "../src/sidepanel";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { fakePathHandlers } from "./helpers/pathHandlersFake";
import { renderConnection, type ConnectionDetailProps, type HeaderMenuState } from "../src/ui/panel/connection";
import { EXAM_MODE_TEXT, INLINE_PENDING_COPY, TEXT_CONN_CHECKING, TEXT_CONN_DETAIL, TEXT_FOCUS_CONFIRM } from "../src/ui/strings";
import type { MonthUse } from "../src/monthUse";

const CONNECTED = TEXT_CONN_DETAIL[0];
const SERVER_DOWN = TEXT_CONN_DETAIL[1];

interface Mounted {
  root: HTMLElement;
  dot: HTMLElement | null;
  menu: HTMLElement | null;
  menuButton: HTMLElement | null;
  focusItem: HTMLElement | null;
  examItem: HTMLElement | null;
}

/** Mounts the header into the document; the caller removes it with `root.remove()`. */
function mount(
  link: ConnectionDetailProps | undefined,
  focus?: { on: boolean; onToggle: () => void },
  exam?: { on: boolean; onToggle: (next: boolean) => void },
  monthUse?: MonthUse,
  menu?: HeaderMenuState,
): Mounted {
  const root = renderConnection(link, vi.fn(), focus, exam, false, monthUse, menu);
  document.body.append(root);
  return {
    root,
    dot: root.querySelector<HTMLElement>(".connind"),
    menu: root.querySelector<HTMLElement>(".header-menu-items"),
    menuButton: root.querySelector<HTMLElement>(".header-menu-toggle"),
    focusItem: root.querySelector<HTMLElement>(".header-menu-items wa-button.focus-toggle"),
    examItem: root.querySelector<HTMLElement>(".header-menu-items wa-switch.exam-mode-switch"),
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("connection dot", () => {
  it("shows no visible status text, the status is the accessible name and title", () => {
    const { root, dot } = mount({ serverUp: true, unsynced: 0 });
    expect(dot?.textContent).toBe("");
    expect(dot?.getAttribute("aria-label")).toBe(CONNECTED);
    expect(dot?.getAttribute("title")).toBe(CONNECTED);
    root.remove();
  });

  it("names the unsynced count in the accessible name when the server is down with marks waiting", () => {
    const { root, dot } = mount({ serverUp: false, unsynced: 3 });
    expect(dot?.getAttribute("aria-label")).toBe(INLINE_PENDING_COPY.serverDownUnsynced.replace("{n}", "3"));
    root.remove();
  });

  it("names Server down and Checking server as their own labels", () => {
    const down = mount({ serverUp: false, unsynced: 0 });
    expect(down.dot?.getAttribute("aria-label")).toBe(SERVER_DOWN);
    down.root.remove();
    const checking = mount(undefined);
    expect(checking.dot?.getAttribute("aria-label")).toBe(TEXT_CONN_CHECKING);
    checking.root.remove();
  });

  it("gives up, down and checking different shape classes, not colour alone", () => {
    const up = mount({ serverUp: true, unsynced: 0 });
    const down = mount({ serverUp: false, unsynced: 0 });
    const checking = mount(undefined);
    expect(up.root.querySelector(".connind .dot.up")).not.toBeNull();
    expect(down.root.querySelector(".connind .dot.down")).not.toBeNull();
    expect(checking.root.querySelector(".connind .dot.checking")).not.toBeNull();
    up.root.remove();
    down.root.remove();
    checking.root.remove();
  });
});

describe("header menu", () => {
  it("holds Focus mode and Exam mode in one menu button with aria-expanded", () => {
    const { root, menuButton, focusItem, examItem } = mount(
      { serverUp: true, unsynced: 0 },
      { on: false, onToggle: vi.fn() },
      { on: false, onToggle: vi.fn() },
    );
    expect(root.querySelectorAll(".header-menu-toggle")).toHaveLength(1);
    expect(menuButton?.getAttribute("aria-expanded")).toBe("false");
    expect(focusItem).not.toBeNull();
    expect(examItem).not.toBeNull();
    root.remove();
  });

  it("toggles Focus mode and Exam mode as before", () => {
    const onFocus = vi.fn();
    const onExam = vi.fn();
    const { root, focusItem, examItem } = mount(undefined, { on: false, onToggle: onFocus }, { on: false, onToggle: onExam });
    focusItem?.click();
    expect(onFocus).toHaveBeenCalledTimes(1);
    examItem?.click();
    expect(onExam).toHaveBeenCalledWith(true);
    root.remove();
  });

  it("names Focus mode on in the closed menu button when focus is on", () => {
    const { root, menuButton } = mount(undefined, { on: true, onToggle: vi.fn() });
    expect(menuButton?.textContent).toBe(`Menu, ${TEXT_FOCUS_CONFIRM[0]} on`);
    root.remove();
  });

  it("names Exam mode on in the closed menu button when exam mode is on", () => {
    const { root, menuButton } = mount(undefined, undefined, { on: true, onToggle: vi.fn() });
    expect(menuButton?.textContent).toBe(`Menu, ${EXAM_MODE_TEXT.switchLabel} on`);
    root.remove();
  });

  it("keeps the menu closed until the button is clicked", async () => {
    const { root, menuButton, menu } = mount(undefined, { on: false, onToggle: vi.fn() });
    expect(menu?.hasAttribute("hidden")).toBe(true);
    menuButton?.click();
    await Promise.resolve();
    expect(menuButton?.getAttribute("aria-expanded")).toBe("true");
    expect(menu?.hasAttribute("hidden")).toBe(false);
    menuButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Promise.resolve();
    expect(menu?.hasAttribute("hidden")).toBe(true);
    expect(menuButton?.getAttribute("aria-expanded")).toBe("false");
    root.remove();
  });

  it("returns focus to the menu button when Escape is pressed on a menu item", async () => {
    const { root, menuButton, focusItem } = mount(undefined, { on: false, onToggle: vi.fn() });
    // jsdom focuses only focusable elements; the wa-button custom elements are not upgraded here.
    menuButton?.setAttribute("tabindex", "0");
    focusItem?.setAttribute("tabindex", "0");
    menuButton?.click();
    await Promise.resolve();
    focusItem?.focus();
    expect(document.activeElement).toBe(focusItem);
    focusItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Promise.resolve();
    expect(document.activeElement).toBe(menuButton);
    root.remove();
  });

  it("stays open across a redraw and closes on Escape", async () => {
    const menu: HeaderMenuState = { open: false };
    const first = mount(undefined, { on: false, onToggle: vi.fn() }, undefined, undefined, menu);
    first.menuButton?.click();
    await Promise.resolve();
    first.root.remove();

    const redrawn = mount(undefined, { on: false, onToggle: vi.fn() }, undefined, undefined, menu);
    expect(redrawn.menu?.hasAttribute("hidden")).toBe(false);
    redrawn.menuButton?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await Promise.resolve();
    expect(redrawn.menu?.hasAttribute("hidden")).toBe(true);
    expect(redrawn.menuButton?.getAttribute("aria-expanded")).toBe("false");
    redrawn.root.remove();
  });

  it("starts closed on a new mount after a test left the menu open", async () => {
    const left = mount(undefined, { on: false, onToggle: vi.fn() });
    left.menuButton?.click();
    await Promise.resolve();
    left.root.remove();

    const next = mount(undefined, { on: false, onToggle: vi.fn() });
    expect(next.menu?.hasAttribute("hidden")).toBe(true);
    expect(next.menuButton?.getAttribute("aria-expanded")).toBe("false");
    next.root.remove();
  });
});

describe("header keeps month use and Settings", () => {
  it("shows the month use and the Settings button in the header row", () => {
    const monthUse: MonthUse = { line: "$1.20 this month", over: false, limitUsd: null };
    const { root } = mount({ serverUp: true, unsynced: 0 }, undefined, undefined, monthUse);
    expect(root.querySelector(".month-use")?.textContent).toContain("$1.20 this month");
    expect(root.querySelector("wa-button.open-settings")).not.toBeNull();
    root.remove();
  });
});

describe("header menu across a panel redraw", () => {
  const session = { baseUrl: "http://localhost:8000", token: "t" };

  function panelHandlers(): PanelHandlers {
    return {
      onTab: vi.fn(),
      onFocusToggle: vi.fn(),
      dailyApi: fakeDailyApi(),
      onSignIn: vi.fn(),
      onDisconnect: vi.fn(),
      onChangeServer: vi.fn(),
      onCancelChange: vi.fn(),
      onKnown: vi.fn(async () => "saved" as const),
      onScan: vi.fn(async () => {}),
      onReview: vi.fn(async () => {}),
      onSetConcept: vi.fn(async () => {}),
      onCloseReview: vi.fn(),
      onOpenCourse: vi.fn(async () => {}),
      onOpenCoursePreview: vi.fn(async () => {}),
      onDeleteCourse: vi.fn(async () => {}),
      ...fakePathHandlers(),
      onCreateCourse: vi.fn(async () => {}),
      onRegenerateCourse: vi.fn(async () => {}),
      onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    };
  }

  it("keeps the menu open when the panel redraws with the same state", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    const state: PanelState = { session, status: { kind: "idle" } };
    renderPanel(root, state, panelHandlers());
    await new Promise((resolve) => setTimeout(resolve, 0));
    root.querySelector<HTMLElement>(".header-menu-toggle")?.click();
    await Promise.resolve();
    expect(root.querySelector(".header-menu-toggle")?.getAttribute("aria-expanded")).toBe("true");

    renderPanel(root, state, panelHandlers());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.querySelector(".header-menu-items")?.hasAttribute("hidden")).toBe(false);
    root.remove();
  });

  it("keeps the menu open when the panel moves to another screen", async () => {
    const root = document.createElement("main");
    document.body.append(root);
    const state: PanelState = { session, status: { kind: "idle" }, tab: "scan" };
    renderPanel(root, state, panelHandlers());
    await new Promise((resolve) => setTimeout(resolve, 0));
    root.querySelector<HTMLElement>(".header-menu-toggle")?.click();
    await Promise.resolve();

    renderPanel(root, { ...state, tab: "today" }, panelHandlers());
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(root.querySelector('.tab-today[aria-current="page"]')).not.toBeNull();
    expect(root.querySelector(".header-menu-items")?.hasAttribute("hidden")).toBe(false);
    root.remove();
  });
});
