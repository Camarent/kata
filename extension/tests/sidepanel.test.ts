// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  renderPanel,
  type PanelHandlers,
  type PanelRow,
  type PanelState,
} from "../src/sidepanel";
import type { SettingsPageHandlers } from "../src/types";
import { MOUNTED_SETTINGS_PAGES } from "../src/ui/panel/settingsHome";
import { rowsFromScanResult } from "../src/sidepanelScan";
import {
  EXAM_MODE_TEXT,
  INLINE_PENDING_COPY,
  SCAN_STATUS_COPY,
  TEXT_CONN_DETAIL,
  TEXT_COURSES_TAB,
  TEXT_SCAN_RESULTS,
} from "../src/ui/strings";
import { failureMessage } from "../src/ui/failureMessages";

const session = { baseUrl: "http://localhost:8000", token: "t" };

function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
  return {
    onTab: vi.fn(),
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
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    ...overrides,
  };
}

function row(
  id: number,
  category: string,
  label: string,
  known: boolean | null,
): PanelRow {
  return { blockId: `b${id}`, topic: { id, category, label }, known };
}

describe("settings tab rows", () => {
  it("opens a page on the screen for every row the home shows", () => {
    const root = document.createElement("main");
    document.body.append(root);
    try {
      // The store-backed pages draw from state.settings, which the page open loads in the app.
      const settings = {
        sites: [],
        jokesEnabled: true,
        jokeIntervalHours: 2,
        theme: "system" as const,
      };
      const state: PanelState = {
        session,
        rows: [],
        status: { kind: "idle" },
        tab: "settings",
        ignored: [],
        settings,
      };
      const redraw = (): void => renderPanel(root, state, panelHandlers);
      const panelHandlers = handlers({
        onOpenSettingsPage: (page) => {
          state.settingsPage = page;
          redraw();
        },
        ignoredList: { onRestore: vi.fn(), onUndo: vi.fn() },
        cloudKey: {
          onOpen: vi.fn(),
          onSave: vi.fn(),
          onTest: vi.fn(),
          onClear: vi.fn(),
          onBack: vi.fn(),
        },
        settingsPages: {
          open: vi.fn(() => Promise.resolve()),
          onRemoveSite: vi.fn(() => Promise.resolve()),
          onAddSite: vi.fn(() => Promise.resolve()),
          onToggleJokes: vi.fn(() => Promise.resolve()),
          onJokeInterval: vi.fn(() => Promise.resolve()),
          onTheme: vi.fn(() => Promise.resolve()),
          onSignOutOpen: vi.fn(),
          onSignOutCancel: vi.fn(),
          onSignOutConfirm: vi.fn(() => Promise.resolve()),
          onBack: vi.fn(),
        },
      });
      redraw();
      expect(root.querySelectorAll("li.settings-row")).toHaveLength(
        MOUNTED_SETTINGS_PAGES.length,
      );
      for (const page of MOUNTED_SETTINGS_PAGES) {
        state.settingsPage = null;
        redraw();
        const row = root.querySelector<HTMLElement>(
          `li.settings-row wa-button.open-${page}`,
        );
        if (row === null) throw new Error(`no row for ${page}`);
        row.click();
        expect(root.querySelector(".settings-home"), page).toBeNull();
        expect(
          root.querySelector(".settings-tab > div > section"),
          page,
        ).not.toBeNull();
      }
    } finally {
      root.remove();
    }
  });
});

function settingsPageHandlers(): SettingsPageHandlers {
  return {
    open: vi.fn(() => Promise.resolve()),
    onRemoveSite: vi.fn(() => Promise.resolve()),
    onAddSite: vi.fn(() => Promise.resolve()),
    onToggleJokes: vi.fn(() => Promise.resolve()),
    onJokeInterval: vi.fn(() => Promise.resolve()),
    onTheme: vi.fn(() => Promise.resolve()),
    onSignOutOpen: vi.fn(),
    onSignOutCancel: vi.fn(),
    onSignOutConfirm: vi.fn(() => Promise.resolve()),
    onBack: vi.fn(),
  };
}

describe("settings pages", () => {
  let root: HTMLElement;

  /** Settings tab state with the given open page; the store-backed values default to none set. */
  function settingsState(overrides: Partial<PanelState>): PanelState {
    return {
      session,
      rows: [],
      status: { kind: "idle" },
      tab: "settings",
      ignored: [],
      settings: {
        sites: [],
        jokesEnabled: true,
        jokeIntervalHours: 2,
        theme: "system",
      },
      ...overrides,
    };
  }

  function drawPage(state: PanelState, pages: SettingsPageHandlers): void {
    renderPanel(root, state, handlers({ settingsPages: pages }));
  }

  /** The element the page draws for the selector; a missing element fails the test. */
  function must(selector: string): HTMLElement {
    const el = root.querySelector<HTMLElement>(selector);
    if (el === null) throw new Error(`no element for ${selector}`);
    return el;
  }

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("connection page shows the server and no confirm before Sign out", () => {
    const pages = settingsPageHandlers();
    drawPage(settingsState({ settingsPage: "connection" }), pages);
    expect(must(".settings-connection .origin").textContent).toContain(
      "http://localhost:8000",
    );
    expect(root.querySelector(".signout-confirm")).toBeNull();
    must(".settings-connection .sign-out").click();
    expect(pages.onSignOutOpen).toHaveBeenCalledTimes(1);
  });

  it("connection page offers Change server and Disconnect and calls the panel handlers", () => {
    const pages = {
      ...settingsPageHandlers(),
      onChangeServer: vi.fn(),
      onDisconnect: vi.fn(),
    };
    drawPage(settingsState({ settingsPage: "connection" }), pages);
    must("wa-button.change-server").click();
    expect(pages.onChangeServer).toHaveBeenCalledTimes(1);
    must("wa-button.disconnect").click();
    expect(pages.onDisconnect).toHaveBeenCalledTimes(1);
  });

  it("sign-out confirm replaces the connection page and calls confirm or cancel", () => {
    const pages = settingsPageHandlers();
    drawPage(
      settingsState({
        settingsPage: "connection",
        signOutConfirm: { failed: false },
      }),
      pages,
    );
    expect(root.querySelector(".settings-connection")).toBeNull();
    must(".cancel-sign-out").click();
    expect(pages.onSignOutCancel).toHaveBeenCalledTimes(1);
    must(".confirm-sign-out").click();
    expect(pages.onSignOutConfirm).toHaveBeenCalledTimes(1);
  });

  it("sign-out confirm shows the refused notice after a failed sign-out", () => {
    drawPage(
      settingsState({
        settingsPage: "connection",
        signOutConfirm: { failed: true },
      }),
      settingsPageHandlers(),
    );
    expect(must(".signout-confirm .error").textContent?.trim()).not.toBe("");
  });

  it("sign-out confirm counts the unsynced marks of the link state, not the offline queue", () => {
    drawPage(
      settingsState({
        settingsPage: "connection",
        link: { serverUp: false, unsynced: 3 },
        signOutConfirm: { failed: false },
      }),
      settingsPageHandlers(),
    );
    expect(must(".signout-confirm .note").textContent).toContain("3");
  });

  it("exam mode error notice shows once on the connection page, under the switch", () => {
    renderPanel(
      root,
      settingsState({
        settingsPage: "connection",
        examMode: true,
        status: { kind: "notice", text: EXAM_MODE_TEXT.errorCore },
      }),
      handlers({
        settingsPages: settingsPageHandlers(),
        onExamModeToggle: vi.fn(),
      }),
    );
    const notices = [...root.querySelectorAll(".status")].filter(
      (p) => p.textContent === EXAM_MODE_TEXT.errorCore,
    );
    expect(notices).toHaveLength(1);
    expect(root.querySelector(".settings-connection")).not.toBeNull();
    // The notice sits under the switch: outside the connection page and before the tab bar.
    expect(root.querySelector(".settings-connection .status")).toBeNull();
    const notice = notices[0];
    expect(notice?.parentElement).toBe(root);
    expect(
      notice?.compareDocumentPosition(must(".tabs")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("other notices still show on the connection page", () => {
    drawPage(
      settingsState({
        settingsPage: "connection",
        status: { kind: "notice", text: "core is unreachable" },
      }),
      settingsPageHandlers(),
    );
    expect(must(".settings-tab .status").textContent).toBe(
      "core is unreachable",
    );
  });

  it("sites page lists each auto-scan site with a remove button that passes its site", () => {
    const pages = settingsPageHandlers();
    const settings = {
      sites: ["a.example", "b.example"],
      jokesEnabled: true,
      jokeIntervalHours: 2,
      theme: "system" as const,
    };
    drawPage(settingsState({ settingsPage: "sites", settings }), pages);
    const sites = [
      ...root.querySelectorAll<HTMLElement>(".settings-sites .site"),
    ].map((el) => el.textContent);
    expect(sites).toEqual(["a.example", "b.example"]);
    const removeButtons = root.querySelectorAll<HTMLElement>(
      ".settings-sites .remove-site",
    );
    removeButtons[0]?.click();
    expect(pages.onRemoveSite).toHaveBeenCalledWith("a.example");
  });

  it("sites page with no sites shows the empty text and no rows", () => {
    drawPage(settingsState({ settingsPage: "sites" }), settingsPageHandlers());
    expect(must(".settings-sites .empty").textContent?.trim()).not.toBe("");
    expect(root.querySelectorAll(".settings-sites .site-row")).toHaveLength(0);
  });

  it("allowlist page draws even before any store page was loaded (settings undefined)", () => {
    drawPage(
      settingsState({ settingsPage: "allowlist", settings: undefined }),
      settingsPageHandlers(),
    );
    must(".settings-allowlist");
  });
});

describe("renderPanel", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("shows the sign-in form without a session", () => {
    const state: PanelState = {
      session: null,
      rows: [],
      status: { kind: "idle" },
    };
    renderPanel(root, state, handlers());
    expect(root.querySelector("form.signin")).not.toBeNull();
    expect(
      root.querySelectorAll('form.signin wa-input[type="text"]'),
    ).toHaveLength(1);
    expect(root.querySelector('wa-input[name="baseUrl"]')).not.toBeNull();
    expect(root.querySelector('input[name="code"]')).toBeNull();
    expect(root.querySelector('input[name="deviceLabel"]')).toBeNull();
    expect(root.querySelector("ul")).toBeNull();
  });

  it("first-run form has an empty server URL with the example placeholder and no default server", () => {
    renderPanel(
      root,
      { session: null, rows: [], status: { kind: "idle" } },
      handlers(),
    );
    const server = root.querySelector<HTMLInputElement>(
      'wa-input[name="baseUrl"]',
    )!;
    expect(server.value).toBe("");
    expect(server.getAttribute("placeholder")).toBe("https://kata.example.org");
    expect(root.querySelector("wa-button[type='submit']")?.textContent).toBe(
      "Sign in",
    );
    expect(root.querySelector("wa-button")?.textContent).not.toBe("Cancel");
  });

  it("sends the sign-in values to onSignIn", () => {
    const h = handlers();
    renderPanel(root, { session: null, rows: [], status: { kind: "idle" } }, h);
    (root.querySelector('wa-input[name="baseUrl"]') as HTMLInputElement).value =
      " https://kata.example.org/ ";
    root
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { cancelable: true }));
    expect(h.onSignIn).toHaveBeenCalledWith({
      baseUrl: "https://kata.example.org/",
    });
  });

  it("does not sign in with an empty server URL and shows a message", async () => {
    const h = handlers();
    renderPanel(root, { session: null, rows: [], status: { kind: "idle" } }, h);
    root
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { cancelable: true }));
    expect(h.onSignIn).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(root.querySelector("p.error")?.textContent).toBe(
        "Enter the server URL",
      ),
    );
  });

  it("connected header shows no server URL and no Change server or Disconnect", () => {
    renderPanel(
      root,
      { session, rows: [], status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("form.signin")).toBeNull();
    expect(root.querySelector("div.panel-head p.origin")).toBeNull();
    expect(
      root.querySelector("div.panel-head wa-button.change-server"),
    ).toBeNull();
    expect(
      root.querySelector("div.panel-head wa-button.disconnect"),
    ).toBeNull();
  });

  it("header connection indicator shows Connected when the server answers", () => {
    renderPanel(
      root,
      {
        session,
        rows: [],
        status: { kind: "idle" },
        link: { serverUp: true, unsynced: 0 },
      },
      handlers(),
    );
    expect(root.querySelector("div.panel-head .connind")?.textContent).toBe(
      TEXT_CONN_DETAIL[0],
    );
  });

  it("header connection indicator shows Server down with the unsynced count when the server is down", () => {
    renderPanel(
      root,
      {
        session,
        rows: [],
        status: { kind: "idle" },
        link: { serverUp: false, unsynced: 3 },
      },
      handlers(),
    );
    expect(root.querySelector("div.panel-head .connind")?.textContent).toBe(
      INLINE_PENDING_COPY.serverDownUnsynced.replace("{n}", "3"),
    );
  });

  it("changing server shows the form prefilled with the session URL and a Cancel button", () => {
    const h = handlers();
    renderPanel(
      root,
      { session, rows: [], status: { kind: "idle" }, changing: true },
      h,
    );
    expect(
      root.querySelector<HTMLInputElement>('wa-input[name="baseUrl"]')?.value,
    ).toBe("http://localhost:8000");
    const cancel = [
      ...root.querySelectorAll<HTMLElement>("button, wa-button"),
    ].find((b) => b.textContent === "Cancel")!;
    cancel.click();
    expect(h.onCancelChange).toHaveBeenCalledTimes(1);
  });

  it("shows a notice on the status line", () => {
    renderPanel(
      root,
      {
        session: null,
        rows: [],
        status: { kind: "notice", text: "core is unreachable" },
      },
      handlers(),
    );
    expect(root.querySelector("p.status")?.textContent).toBe(
      "core is unreachable",
    );
  });

  it("shows each result once: N results give N rows and no category groups", () => {
    const state: PanelState = {
      session,
      rows: [
        row(1, "greetings", "hola", false),
        row(2, "food", "pan", false),
        row(3, "greetings", "adios", true),
      ],
      status: { kind: "idle" },
    };
    renderPanel(root, state, handlers());
    expect(root.querySelectorAll(".groups li.rrow")).toHaveLength(3);
    expect(root.querySelector("section.group")).toBeNull();
  });

  it("groups each row under the heading of its block, not under the concept label", () => {
    const state: PanelState = {
      session,
      rows: [
        { ...row(1, "Paging", "x", false), heading: "Virtual memory" },
        { ...row(2, "Segmentation", "y", false), heading: "Virtual memory" },
        row(3, "Cache", "z", false),
      ],
      status: { kind: "idle" },
    };
    renderPanel(root, state, handlers());
    const groups = root.querySelectorAll("details.group");
    expect(groups).toHaveLength(2);
    expect(groups[0]?.querySelector("summary")?.textContent).toContain(
      "Virtual memory",
    );
    expect(groups[0]?.querySelectorAll("li.rrow")).toHaveLength(2);
  });

  it("shows the I know this button only on unknown tagged rows", () => {
    const state: PanelState = {
      session,
      rows: [row(1, "c", "known one", true), row(2, "c", "new one", false)],
      status: { kind: "idle" },
    };
    renderPanel(root, state, handlers());
    const buttons = [...root.querySelectorAll<HTMLElement>("wa-button")].filter(
      (b) => b.textContent === INLINE_PENDING_COPY.knownIKnowThis,
    );
    expect(buttons).toHaveLength(1);
    expect(
      root.querySelectorAll("li.rrow")[0]?.querySelector("wa-button"),
    ).toBeNull();
  });

  it("shows the status line for scanning and partial", () => {
    const status = (s: PanelState["status"]) => {
      renderPanel(root, { session, rows: [], status: s }, handlers());
      return root.querySelector("p.status")?.textContent;
    };
    expect(status({ kind: "scanning" })).toBe("scanning");
    expect(status({ kind: "partial", done: 2, total: 5 })).toBe(
      "partial: 2 of 5",
    );
  });

  it("a timed-out scan shows the offline banner and no raw status line", () => {
    renderPanel(
      root,
      { session, rows: [], status: { kind: "error", reason: "timeout" } },
      handlers(),
    );
    expect(root.querySelector(".banner.warn")?.textContent).toBe(
      failureMessage("network").message,
    );
    expect(root.querySelector("p.status")).toBeNull();
    expect(root.textContent).not.toContain("Core did not answer in time");
  });

  it("a failed or auth scan shows the error banner and no raw status line", () => {
    renderPanel(
      root,
      { session, rows: [], status: { kind: "error", reason: "auth" } },
      handlers(),
    );
    expect(root.querySelector(".banner.err")?.textContent).toBe(
      failureMessage("http_401").message,
    );
    expect(root.querySelector("p.status")).toBeNull();
    expect(root.textContent).not.toContain("Sign-in failed or expired");
  });

  it("does not sign in with a blank server URL and shows one alert in the form", async () => {
    const h = handlers();
    renderPanel(root, { session: null, rows: [], status: { kind: "idle" } }, h);
    const form = root.querySelector("form")!;
    (root.querySelector('wa-input[name="baseUrl"]') as HTMLInputElement).value =
      "   ";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(h.onSignIn).not.toHaveBeenCalled();
    await vi.waitFor(() =>
      expect(root.querySelectorAll("p.error")[0]?.textContent).toBe(
        "Enter the server URL",
      ),
    );
    const errors = root.querySelectorAll("p.error");
    expect(errors).toHaveLength(1);
    expect(errors[0].getAttribute("role")).toBe("alert");
    expect(errors[0].closest("form")).toBe(form);
  });

  it("clears the message and signs in once when the form is filled", async () => {
    const h = handlers();
    renderPanel(root, { session: null, rows: [], status: { kind: "idle" } }, h);
    const form = root.querySelector("form")!;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    (root.querySelector('wa-input[name="baseUrl"]') as HTMLInputElement).value =
      "https://kata.example.org";
    let finish!: () => void;
    h.onSignIn.mockReturnValueOnce(
      new Promise<void>((resolve) => (finish = resolve)),
    );
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(h.onSignIn).toHaveBeenCalledTimes(1);
    expect(h.onSignIn).toHaveBeenCalledWith({
      baseUrl: "https://kata.example.org",
    });
    await vi.waitFor(() =>
      expect(root.querySelector("p.error")?.textContent).toBe("Signing in..."),
    );
    finish();
    await vi.waitFor(() =>
      expect(root.querySelector("p.error")?.textContent).toBe(""),
    );
  });

  it("signed out with error status shows the signed-out notice and the status line", () => {
    renderPanel(
      root,
      { session: null, rows: [], status: { kind: "error", reason: "auth" } },
      handlers(),
    );
    expect(root.querySelector("div.signed-out")).not.toBeNull();
    expect(root.querySelector("form.signin")).toBeNull();
    expect(root.querySelector("p.status")?.textContent).toBe(
      "Sign-in failed or expired",
    );
  });

  it("signed out with idle status shows no status line", () => {
    renderPanel(
      root,
      { session: null, rows: [], status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("p.status")).toBeNull();
  });

  it("signed in with no rows and idle status shows the empty state", () => {
    renderPanel(
      root,
      { session, rows: [], status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("p.empty")?.textContent).toBe(
      TEXT_SCAN_RESULTS[27],
    );
    expect(root.querySelector("section.group")).toBeNull();
  });

  it("signed in with one row does not show the empty state", () => {
    renderPanel(
      root,
      { session, rows: [row(1, "c", "pan", false)], status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("p.empty")).toBeNull();
    expect(root.querySelectorAll(".groups li.rrow")).toHaveLength(1);
  });

  it("the scan screen lists both scan rows by label", () => {
    const rows = [row(1, "c", "pan", false), row(2, "c", "whisk", true)];
    renderPanel(root, { session, rows, status: { kind: "idle" } }, handlers());
    const labels = [
      ...root.querySelectorAll("section.scan-results .groups li.rrow span.nm"),
    ].map((node) => node.textContent);
    expect(labels).toEqual(["pan", "whisk"]);
  });

  it("a failed block is not a row: the list omits it and one failure line counts it", () => {
    const rows: PanelRow[] = [
      row(1, "c", "pan", false),
      { blockId: "b9", topic: null, known: null, reason: "timed out" },
    ];
    renderPanel(root, { session, rows, status: { kind: "idle" } }, handlers());
    const labels = [
      ...root.querySelectorAll("section.scan-results .groups li.rrow span.nm"),
    ].map((node) => node.textContent);
    expect(labels).toEqual(["pan"]);
    expect(root.querySelector("p.failed")?.textContent).toBe(
      `${TEXT_SCAN_RESULTS[32]} 1`,
    );
  });

  it("a failed chunk is never a topic row: no row is titled 'timed out'", () => {
    const rows: PanelRow[] = [
      row(1, "c", "pan", false),
      { blockId: "b9", topic: null, known: null, reason: "timed out" },
    ];
    renderPanel(root, { session, rows, status: { kind: "idle" } }, handlers());
    const labels = [
      ...root.querySelectorAll("section.scan-results .groups li.rrow span.nm"),
    ].map((node) => node.textContent);
    expect(labels).toEqual(["pan"]);
    expect(
      root.querySelector("section.scan-results")?.textContent,
    ).not.toContain("timed out");
  });

  it("every block failed shows the error banner and no row list", () => {
    const rows: PanelRow[] = [
      { blockId: "b9", topic: null, known: null, reason: "job failed" },
    ];
    renderPanel(root, { session, rows, status: { kind: "idle" } }, handlers());
    expect(root.querySelector(".banner.err")).not.toBeNull();
    expect(root.querySelectorAll("li.rrow")).toHaveLength(0);
    expect(root.querySelector("p.failed")?.textContent).toBe(
      `${TEXT_SCAN_RESULTS[32]} 1`,
    );
  });

  it("a scan with no failed block shows no failure line", () => {
    renderPanel(
      root,
      { session, rows: [row(1, "c", "pan", false)], status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("p.failed")).toBeNull();
  });

  it("calls onKnown once on click and shows queued text when offline", async () => {
    const h = handlers({ onKnown: vi.fn(async () => "queued" as const) });
    renderPanel(
      root,
      { session, rows: [row(7, "c", "pan", false)], status: { kind: "idle" } },
      h,
    );
    const button = [...root.querySelectorAll<HTMLElement>("wa-button")].find(
      (b) => b.textContent === INLINE_PENDING_COPY.knownIKnowThis,
    )!;
    button.click();
    await vi.waitFor(() =>
      expect(root.querySelector("span.note")?.textContent).toBe(
        INLINE_PENDING_COPY.knownQueuedOffline,
      ),
    );
    expect(h.onKnown).toHaveBeenCalledTimes(1);
    expect(h.onKnown).toHaveBeenCalledWith(7, "b7");
  });

  it("a block marked known stays known when a re-scan reports it new again", () => {
    const state: PanelState = {
      session,
      rows: [row(7, "c", "pan", false), row(8, "c", "pan", false)],
      status: { kind: "idle" },
      knownBlocks: new Set(["b7"]),
    };
    renderPanel(root, state, handlers());
    const badges = [...root.querySelectorAll("li.rrow .badge")].map(
      (n) => n.textContent,
    );
    expect(badges).toEqual([TEXT_SCAN_RESULTS[15], TEXT_SCAN_RESULTS[17]]);
  });

  it("a successful I know this re-renders the row: badge known, button gone", async () => {
    const h = handlers({ onKnown: vi.fn(async () => "saved" as const) });
    renderPanel(
      root,
      { session, rows: [row(7, "c", "pan", false)], status: { kind: "idle" } },
      h,
    );
    const item = root.querySelector("li.rrow")!;
    expect(item.querySelector(".badge")?.textContent).toBe(
      TEXT_SCAN_RESULTS[17],
    );
    item.querySelector<HTMLElement>("wa-button")!.click();
    await vi.waitFor(() =>
      expect(item.querySelector("span.note")?.textContent).toBe(
        INLINE_PENDING_COPY.knownSaved,
      ),
    );
    expect(item.querySelector(".badge")?.textContent).toBe(
      TEXT_SCAN_RESULTS[15],
    );
    expect(item.querySelector("wa-button")).toBeNull();
  });

  it("renders a hostile topic label as text (decoy)", () => {
    const hostile = "<img src=x onerror=alert(1)>";
    renderPanel(
      root,
      {
        session,
        rows: [row(9, "c", hostile, false)],
        status: { kind: "idle" },
      },
      handlers(),
    );
    const label = root.querySelector("span.nm")!;
    expect(label.textContent).toBe(hostile);
    expect(root.querySelector("img")).toBeNull();
  });

  it("shows the tab bar and the Scan page button only in the connected view", () => {
    renderPanel(
      root,
      { session: null, rows: [], status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("button.scan-page")).toBeNull();
    expect(root.querySelector("nav.tabs")).toBeNull();
    renderPanel(
      root,
      { session: session, rows: [], status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("button.scan-page")?.textContent).toBe(
      TEXT_SCAN_RESULTS[1],
    );
    expect(
      [...root.querySelectorAll("nav.tabs wa-tab")].map((b) => b.textContent),
    ).toEqual([
      // Literal labels: a reorder of the inventory must fail here, not rename a tab silently.
      "Scan results",
      "Courses",
      "Tracks",
      "Review",
    ]);
    expect(
      root
        .querySelector("nav.tabs wa-tab[aria-current]")
        ?.classList.contains("tab-scan"),
    ).toBe(true);
  });

  it("calls onScan when Scan page is clicked", () => {
    const h = handlers();
    renderPanel(root, { session, rows: [], status: { kind: "idle" } }, h);
    root.querySelector<HTMLButtonElement>("button.scan-page")!.click();
    expect(h.onScan).toHaveBeenCalledTimes(1);
  });

  it("keeps Scan page enabled while a scan is in flight: the jobs line shows the scan", () => {
    renderPanel(
      root,
      { session, rows: [], status: { kind: "scanning" } },
      handlers(),
    );
    expect(
      root.querySelector<HTMLButtonElement>("button.scan-page")?.disabled,
    ).toBe(false);
    expect(root.querySelector("p.status")?.textContent).toBe("scanning");
  });

  it("server up: Scan page is enabled and shows no server-down reason", () => {
    renderPanel(
      root,
      {
        session,
        rows: [],
        status: { kind: "idle" },
        link: { serverUp: true, unsynced: 0 },
      },
      handlers(),
    );
    expect(
      root.querySelector<HTMLButtonElement>("button.scan-page")?.disabled,
    ).toBe(false);
    expect(root.querySelector("p.server-down")).toBeNull();
  });

  it("server down: Scan page is disabled with the server-down reason", () => {
    renderPanel(
      root,
      {
        session,
        rows: [],
        status: { kind: "idle" },
        link: { serverUp: false, unsynced: 0 },
      },
      handlers(),
    );
    expect(
      root.querySelector<HTMLButtonElement>("button.scan-page")?.disabled,
    ).toBe(true);
    expect(root.querySelector(".scan-page-hint")?.textContent).toBe(
      SCAN_STATUS_COPY.scanPageDisabledHint,
    );
    expect(
      root.querySelector(".scan-status-slot .scan-error-message")?.textContent,
    ).toBe(SCAN_STATUS_COPY.serverUnreachable);
  });

  it("calls onTab with the tab of the clicked tab button", () => {
    const h = handlers();
    renderPanel(root, { session, rows: [], status: { kind: "idle" } }, h);
    for (const tab of ["review", "courses", "tracks", "scan"]) {
      root.querySelector<HTMLElement>(`nav.tabs wa-tab.tab-${tab}`)!.click();
      expect(h.onTab).toHaveBeenLastCalledWith(tab);
    }
    expect(h.onTab).toHaveBeenCalledTimes(4);
  });

  it("draws the review rows when state.review is set and marks the Review tab", () => {
    const state: PanelState = {
      session,
      rows: [row(1, "greetings", "hola", false)],
      status: { kind: "idle" },
      review: [
        { conceptId: 5, label: "ser", state: null, evidence: "" },
        { conceptId: 6, label: "estar", state: "known", evidence: "" },
      ],
    };
    renderPanel(root, state, handlers());
    expect(
      [...root.querySelectorAll("li.review-row span.label")].map(
        (s) => s.textContent,
      ),
    ).toEqual(["ser", "estar"]);
    expect(root.querySelector("section.group")).toBeNull();
    expect(root.querySelector("button.scan-page")).toBeNull();
    expect(
      root
        .querySelector("nav.tabs wa-tab[aria-current]")
        ?.classList.contains("tab-review"),
    ).toBe(true);
  });

  const reviewState = (extra: Partial<PanelState> = {}): PanelState => ({
    session,
    rows: [],
    status: { kind: "idle" },
    review: [{ conceptId: 5, label: "ser", state: null, evidence: "" }],
    ...extra,
  });

  it("server up: the review Quiz me button is enabled with no server-down reason", () => {
    renderPanel(
      root,
      reviewState({ link: { serverUp: true, unsynced: 0 } }),
      handlers(),
    );
    expect(root.querySelector<HTMLButtonElement>("button.quiz")?.disabled).toBe(
      false,
    );
    expect(root.querySelector(".server-down")).toBeNull();
  });

  it("server down: the review Quiz me button is disabled with the server-down reason", () => {
    renderPanel(
      root,
      reviewState({ link: { serverUp: false, unsynced: 0 } }),
      handlers(),
    );
    expect(root.querySelector<HTMLButtonElement>("button.quiz")?.disabled).toBe(
      true,
    );
    expect(root.querySelector(".server-down")?.textContent).toBe(
      "Server down. Quiz is off.",
    );
  });

  const trackDetailState = (serverUp: boolean): PanelState => ({
    session,
    rows: [],
    status: { kind: "idle" },
    tab: "tracks",
    trackScreen: { kind: "detail", trackId: 7 },
    trackViews: {
      7: {
        name: "Spanish",
        goal: "",
        deadline: "",
        progress: "",
        velocity: "",
        finishEarly: false,
        tooSlow: false,
        dropReason: null,
        sources: [],
      },
    },
    link: { serverUp, unsynced: 0 },
  });
  const trackDetailHandlers = () =>
    handlers({
      trackDetail: { onBack: vi.fn(), onAddSource: vi.fn(), onQuiz: vi.fn() },
    });

  it("the tracks list renders each row's progress, and a row with no progress keeps its name", () => {
    renderPanel(
      root,
      {
        session,
        rows: [],
        status: { kind: "idle" },
        tab: "tracks",
        tracks: {
          state: "ready",
          rows: [
            {
              id: 7,
              name: "Spanish",
              progress: "50%",
              tooSlow: true,
              added: "2026-01-02",
              priority: 1,
            },
            {
              id: 8,
              name: "Latin",
              progress: "",
              tooSlow: false,
              added: "2026-01-03",
              priority: 2,
            },
          ],
          sort: "name",
        },
        link: { serverUp: true, unsynced: 0 },
      },
      handlers(),
    );
    const progress = Array.from(root.querySelectorAll(".progress")).map(
      (el) => el.textContent ?? "",
    );
    // A track with no progress value shows Not set yet in its Progress element.
    expect(progress).toHaveLength(2);
    expect(progress[0]).toContain("50%");
    expect(progress[1]).toBe("Progress: Not set yet.");
    expect(root.textContent).toContain("Latin");
  });

  it("the track detail shows the goal's progress, velocity and the too-slow note", () => {
    const state: PanelState = {
      ...trackDetailState(true),
      trackViews: {
        7: {
          name: "Spanish",
          goal: "Rust basics",
          deadline: "2026-12-31",
          progress: "50%",
          velocity: "0.4 / week",
          finishEarly: false,
          tooSlow: true,
          dropReason: null,
          sources: [],
        },
      },
    };
    renderPanel(root, state, trackDetailHandlers());
    expect(root.textContent).toContain("50%");
    expect(root.textContent).toContain("0.4 / week");
    expect(root.textContent).toContain("Too slow for the deadline.");
  });

  it("server up: the track detail Quiz button is enabled with no server-down reason", () => {
    renderPanel(root, trackDetailState(true), trackDetailHandlers());
    expect(root.querySelector<HTMLButtonElement>("button.quiz")?.disabled).toBe(
      false,
    );
    expect(root.querySelector(".server-down")).toBeNull();
  });

  it("server down: the track detail Quiz button is disabled with the server-down reason", () => {
    renderPanel(root, trackDetailState(false), trackDetailHandlers());
    expect(root.querySelector<HTMLButtonElement>("button.quiz")?.disabled).toBe(
      true,
    );
    expect(root.querySelector(".server-down")?.textContent).toBe(
      "Server down. Quiz is off.",
    );
  });

  it("server up: clicking the review Quiz me button calls onReviewQuiz", () => {
    const h = handlers({ onReviewQuiz: vi.fn() });
    renderPanel(
      root,
      reviewState({ link: { serverUp: true, unsynced: 0 } }),
      h,
    );
    root.querySelector<HTMLButtonElement>("button.quiz")?.click();
    expect(h.onReviewQuiz).toHaveBeenCalledTimes(1);
  });

  it("sends the chosen state to onSetConcept from a review row", async () => {
    const h = handlers();
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      review: [{ conceptId: 5, label: "ser", state: null, evidence: "" }],
    };
    renderPanel(root, state, h);
    const learning = [
      ...root.querySelectorAll<HTMLElement>("wa-button.state-button"),
    ].find((b) => b.getAttribute("aria-label") === "Learning")!;
    learning.click();
    await vi.waitFor(() => expect(h.onSetConcept).toHaveBeenCalledTimes(1));
    expect(h.onSetConcept).toHaveBeenCalledWith(5, "learning");
  });

  it("draws the screen of the stored tab: courses, tracks, settings", () => {
    const base = { session, rows: [], status: { kind: "idle" } } as const;
    renderPanel(root, { ...base, tab: "courses" }, handlers());
    expect(root.querySelector("section.courses-tab")).not.toBeNull();
    renderPanel(root, { ...base, tab: "tracks" }, handlers());
    expect(root.querySelector("section.tracks-tab")).not.toBeNull();
    renderPanel(root, { ...base, tab: "settings" }, handlers());
    expect(root.querySelector("section.settings-home")).not.toBeNull();
    expect(root.querySelector("section.local-model")).toBeNull();
    expect(root.querySelector("button.scan-page")).toBeNull();
  });

  it("mounts the local model settings form on the Settings tab when a handler is given", () => {
    const localModel = {
      settings: { host: "127.0.0.1", port: 11434, models: {} },
      probe: null,
    };
    const h = handlers({
      localModel: {
        onSave: vi.fn(async () => {}),
        onCheck: vi.fn(async () => {}),
      },
    });
    renderPanel(
      root,
      {
        session,
        rows: [],
        status: { kind: "idle" },
        tab: "settings",
        settingsPage: "models",
        localModel,
      },
      h,
    );
    expect(root.querySelector("form.local-model-form")).not.toBeNull();
  });

  it("keeps a typed host value and its focus when the panel is drawn again", () => {
    const localModel = {
      settings: { host: "127.0.0.1", port: 11434, models: {} },
      probe: null,
    };
    const h = handlers({
      localModel: {
        onSave: vi.fn(async () => {}),
        onCheck: vi.fn(async () => {}),
      },
    });
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      tab: "settings",
      settingsPage: "models",
      localModel,
    };
    renderPanel(root, state, h);
    const host = root.querySelector<HTMLInputElement>(
      "input[aria-label='Host']",
    );
    if (host === null) throw new Error("host input missing");
    host.focus();
    host.value = "10.0.0.5";
    host.setSelectionRange(2, 2);

    renderPanel(root, { ...state, status: { kind: "scanning" } }, h);

    const again = root.querySelector<HTMLInputElement>(
      "input[aria-label='Host']",
    );
    expect(again?.value).toBe("10.0.0.5");
    expect(again).toBe(document.activeElement);
    expect(again?.selectionStart).toBe(2);
  });

  it("a successful save wins over the typed host value on the draw right after it", () => {
    const stored = { host: "127.0.0.1", port: 11434, models: {} };
    const h = handlers({
      localModel: {
        onSave: vi.fn(async () => {}),
        onCheck: vi.fn(async () => {}),
      },
    });
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      tab: "settings",
      settingsPage: "models",
      localModel: { settings: stored, probe: null },
    };
    renderPanel(root, state, h);
    const host = root.querySelector<HTMLInputElement>(
      "input[aria-label='Host']",
    );
    if (host === null) throw new Error("host input missing");
    host.value = "10.0.0.5";

    // onSave stores the view with the saved flag, then draws.
    state.localModel = {
      settings: stored,
      probe: null,
      notice: "Saved.",
      saved: true,
    };
    renderPanel(root, state, h);

    expect(
      root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value,
    ).toBe("127.0.0.1");
  });

  it("keeps a host typed after a save when the panel is drawn again", () => {
    const stored = { host: "127.0.0.1", port: 11434, models: {} };
    const h = handlers({
      localModel: {
        onSave: vi.fn(async () => {}),
        onCheck: vi.fn(async () => {}),
      },
    });
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      tab: "settings",
      settingsPage: "models",
      localModel: {
        settings: stored,
        probe: null,
        notice: "Saved.",
        saved: true,
      },
    };
    renderPanel(root, state, h);
    // The save handler clears the flag after its draw.
    if (state.localModel !== undefined) state.localModel.saved = false;
    const host = root.querySelector<HTMLInputElement>(
      "input[aria-label='Host']",
    );
    if (host === null) throw new Error("host input missing");
    host.value = "10.0.0.5";

    renderPanel(root, { ...state, status: { kind: "scanning" } }, h);

    expect(
      root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value,
    ).toBe("10.0.0.5");
  });

  it("shows a new pendingUrl prefill over text typed in the sign-in base URL field", () => {
    const state: PanelState = {
      session: null,
      rows: [],
      status: { kind: "idle" },
      pendingUrl: "https://first.example",
    };
    renderPanel(root, state, handlers());
    const server = root.querySelector<HTMLInputElement>(
      'wa-input[name="baseUrl"]',
    );
    if (server === null) throw new Error("base URL input missing");
    server.value = "https://typed.example";

    state.pendingUrl = "https://new.example";
    renderPanel(root, state, handlers());

    expect(
      root.querySelector<HTMLInputElement>('wa-input[name="baseUrl"]')?.value,
    ).toBe("https://new.example");
  });

  it("shows the saved values on both draws of one save", () => {
    const stored = { host: "127.0.0.1", port: 11434, models: {} };
    const h = handlers({
      localModel: {
        onSave: vi.fn(async () => {}),
        onCheck: vi.fn(async () => {}),
      },
    });
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      tab: "settings",
      settingsPage: "models",
      localModel: {
        settings: stored,
        probe: null,
        notice: "Saved.",
        saved: true,
      },
    };
    renderPanel(root, state, h);
    const host = root.querySelector<HTMLInputElement>(
      "input[aria-label='Host']",
    );
    if (host === null) throw new Error("host input missing");
    host.value = "10.0.0.5";

    renderPanel(root, state, h);

    expect(
      root.querySelector<HTMLInputElement>("input[aria-label='Host']")?.value,
    ).toBe("127.0.0.1");
  });

  it("does not restore typed text into a labelled input outside the local model sections", () => {
    const state: PanelState = {
      session,
      rows: [],
      status: { kind: "idle" },
      review: [{ conceptId: 5, label: "ser", state: null, evidence: "" }],
    };
    renderPanel(root, state, handlers());
    const search = root.querySelector<HTMLInputElement>("input.review-search");
    if (search === null) throw new Error("review search input missing");
    search.value = "ser";

    renderPanel(root, state, handlers());

    expect(
      root.querySelector<HTMLInputElement>("input.review-search")?.value,
    ).toBe("");
  });

  const courses = [
    { id: 4, title: "Algebra" },
    { id: 9, title: "Biology" },
  ];
  const coursesState = (extra: Partial<PanelState> = {}): PanelState => ({
    session,
    rows: [],
    status: { kind: "idle" },
    tab: "courses",
    courses,
    ...extra,
  });

  it("draws one Open course button per ready course on the Courses tab, and no Delete on the row", () => {
    renderPanel(root, coursesState(), handlers());
    const tab = root.querySelector("section.courses-tab")!;
    expect(
      [...tab.querySelectorAll("li span:first-child")].map(
        (s) => s.textContent,
      ),
    ).toEqual(["Algebra", "Biology"]);
    expect(
      [...tab.querySelectorAll("li button")].map((b) => b.textContent),
    ).toEqual([TEXT_COURSES_TAB[5], TEXT_COURSES_TAB[5]]);
  });

  it("shows the empty text with no courses and the could-not-load text after a failed load", () => {
    renderPanel(root, coursesState({ courses: [] }), handlers());
    expect(root.querySelector("section.courses-tab p.empty")?.textContent).toBe(
      TEXT_COURSES_TAB[3],
    );
    renderPanel(root, coursesState({ coursesFailed: true }), handlers());
    expect(root.querySelector("section.courses-tab p.error")?.textContent).toBe(
      TEXT_COURSES_TAB[23],
    );
  });

  it("turns Generate course off while the server is down", () => {
    renderPanel(
      root,
      coursesState({ link: { serverUp: false, unsynced: 0 } }),
      handlers(),
    );
    const generate = [
      ...root.querySelectorAll<HTMLButtonElement>("section.courses-tab button"),
    ].find((b) => b.textContent === TEXT_COURSES_TAB[8])!;
    expect(generate.disabled).toBe(true);
  });

  it("Generate course calls onOpenGenerate, and the open generate screen replaces the Courses tab", () => {
    const h = handlers({ onOpenGenerate: vi.fn() });
    renderPanel(root, coursesState({ courses: [] }), h);
    const generate = [
      ...root.querySelectorAll<HTMLButtonElement>("section.courses-tab button"),
    ].find((b) => b.textContent === TEXT_COURSES_TAB[8])!;
    generate.click();
    expect(h.onOpenGenerate).toHaveBeenCalledTimes(1);
    renderPanel(root, coursesState({ courses: [], courseGenerate: true }), h);
    expect(root.querySelector("form.course-generate")).not.toBeNull();
    expect(root.querySelector("section.courses-tab")).toBeNull();
  });

  describe("local model section", () => {
    const modelText = (): string | null | undefined =>
      root.querySelector("section.local-model p.modelhost-text")?.textContent;
    const modelRows = (): string[] =>
      [...root.querySelectorAll("section.local-model li.model")].map(
        (li) => li.textContent ?? "",
      );
    const modelButton = (className: string): HTMLButtonElement =>
      root.querySelector<HTMLButtonElement>(
        `section.local-model button.${className}`,
      )!;
    const draw = (h: PanelHandlers): void =>
      renderPanel(
        root,
        {
          session,
          rows: [],
          status: { kind: "idle" },
          tab: "settings",
          settingsPage: "models",
          courses,
        },
        h,
      );
    it.each([
      ["modelhost-start", "Start", { action: "start" }],
      ["modelhost-measure", "Measure", { action: "measure" }],
      ["modelhost-status", "Status", { action: "status" }],
    ])(
      "runs the %s button as a %s request",
      async (className, label, request) => {
        const h = handlers();
        draw(h);
        expect(modelButton(className).textContent).toBe(label);
        modelButton(className).click();
        expect(h.onModelhost).toHaveBeenCalledWith(request);
        await vi.waitFor(() => expect(modelText()).toBe("done"));
      },
    );

    it("sends the chosen engine with Use engine", async () => {
      const h = handlers();
      draw(h);
      expect(modelButton("modelhost-use").textContent).toBe("Use engine");
      const engine = root.querySelector<HTMLSelectElement>(
        "section.local-model select",
      )!;
      expect([...engine.options].map((option) => option.value)).toEqual([
        "ollama",
        "strata",
        "none",
      ]);
      engine.value = "strata";
      modelButton("modelhost-use").click();
      expect(h.onModelhost).toHaveBeenCalledWith({
        action: "use",
        engine: "strata",
      });
      await vi.waitFor(() => expect(modelText()).toBe("done"));
    });

    it("disables the buttons while a job runs", async () => {
      let finish = (): void => {};
      const h = handlers({
        onModelhost: vi.fn(
          () =>
            new Promise<{ ok: boolean; text: string }>(
              (resolve) => (finish = () => resolve({ ok: true, text: "done" })),
            ),
        ),
      });
      draw(h);
      modelButton("modelhost-start").click();
      expect(modelButton("modelhost-start").disabled).toBe(true);
      expect(modelButton("modelhost-use").disabled).toBe(true);
      finish();
      await vi.waitFor(() =>
        expect(modelButton("modelhost-start").disabled).toBe(false),
      );
    });

    it.each([
      ["modelhost-start", "Start"],
      ["modelhost-measure", "Measure"],
      ["modelhost-status", "Status"],
      ["modelhost-use", "Use engine"],
    ])(
      "shows the mapped copy when the %s button (%s) rejects",
      async (className) => {
        const h = handlers({
          onModelhost: vi.fn(async () =>
            Promise.reject(new Error("Failed to fetch")),
          ),
        });
        draw(h);
        modelButton(className).click();
        await vi.waitFor(() =>
          expect(modelText()).toBe(failureMessage("network").message),
        );
      },
    );

    it("shows no raw error text when a modelhost request rejects with another error", async () => {
      const h = handlers({
        onModelhost: vi.fn(async () =>
          Promise.reject(new Error("worker pid 4411 crashed")),
        ),
      });
      draw(h);
      modelButton("modelhost-start").click();
      await vi.waitFor(() =>
        expect(modelText()).toBe(failureMessage("unknown").message),
      );
    });

    it("sends nothing for an engine value outside the list", () => {
      const h = handlers();
      draw(h);
      const engine = root.querySelector<HTMLSelectElement>(
        "section.local-model select",
      )!;
      engine.value = "";
      modelButton("modelhost-use").click();
      expect(h.onModelhost).not.toHaveBeenCalled();
    });

    it("shows the waiting text when the job is still pending after the timeout", async () => {
      const h = handlers({
        onModelhost: vi.fn(async () => "pending" as const),
      });
      draw(h);
      modelButton("modelhost-measure").click();
      await vi.waitFor(() =>
        expect(modelText()).toBe("waiting for the PC worker"),
      );
    });

    it("shows each model's fits, with null shown as unknown", async () => {
      const capabilities = {
        models: {
          qwen: { fits_alone: true, fits_together: null },
          llama: { fits_alone: false, fits_together: false },
          mini: {},
        },
      };
      const h = handlers({
        onModelhost: vi.fn(async () => ({
          ok: true,
          text: "measured",
          capabilities,
        })),
      });
      draw(h);
      modelButton("modelhost-measure").click();
      await vi.waitFor(() => expect(modelRows()).toHaveLength(3));
      expect(modelText()).toBe("measured");
      expect(modelRows()).toEqual([
        "qwen: alone fits, together unknown",
        "llama: alone does not fit, together does not fit",
        "mini: alone unknown, together unknown",
      ]);
    });

    it("shows the error text when the job fails", async () => {
      const h = handlers({
        onModelhost: vi.fn(async () =>
          Promise.reject(new Error("modelhost job 7 failed")),
        ),
      });
      draw(h);
      modelButton("modelhost-status").click();
      await vi.waitFor(() =>
        expect(modelText()).toBe(failureMessage("unknown").message),
      );
      expect(modelButton("modelhost-status").disabled).toBe(false);
    });

    it("shows the reason text when the job failed with a core error code", async () => {
      const h = handlers({
        onModelhost: vi.fn(async () => ({
          failed: true as const,
          reason: "relay_offline",
        })),
      });
      draw(h);
      modelButton("modelhost-start").click();
      await vi.waitFor(() =>
        expect(modelText()).toBe(failureMessage("relay_offline").message),
      );
      expect(modelRows()).toEqual([]);
    });
  });

  const tabButton = (course: string, label: string): HTMLButtonElement => {
    const item = [...root.querySelectorAll("section.courses-tab li")].find(
      (li) => li.querySelector("span")?.textContent === course,
    )!;
    return [...item.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === label,
    )!;
  };

  it("calls onOpenCoursePreview with the course id when Open course is clicked", () => {
    const h = handlers();
    renderPanel(root, coursesState(), h);
    tabButton("Biology", TEXT_COURSES_TAB[5]).click();
    expect(h.onOpenCoursePreview).toHaveBeenCalledTimes(1);
    expect(h.onOpenCoursePreview).toHaveBeenCalledWith(9);
  });
});

describe("rowsFromScanResult", () => {
  it("carries each extracted block's heading onto its row", () => {
    const rows = rowsFromScanResult({
      areaId: 1,
      topicId: 2,
      area: "cs",
      topic: "Memory",
      blocks: [
        { blockId: "r1", heading: "Virtual memory", concepts: [] },
        { blockId: "r2", concepts: [] },
      ],
      chunks: [],
    } as never);
    expect(rows.map((row) => row.heading)).toEqual([
      "Virtual memory",
      undefined,
    ]);
  });

  it("carries the first matched concept's id onto its row, and no id when no concept matched", () => {
    const rows = rowsFromScanResult({
      areaId: 1,
      topicId: 2,
      area: "cs",
      topic: "Memory",
      blocks: [
        { blockId: "r1", concepts: [{ conceptId: null }, { conceptId: 5 }] },
        { blockId: "r2", concepts: [{ conceptId: null }] },
      ],
      chunks: [],
    } as never);
    expect(rows[0]?.conceptId).toBe(5);
    expect(rows[1]).not.toHaveProperty("conceptId");
  });

  it("gives no panel row for a failed chunk", () => {
    const rows = rowsFromScanResult({
      areaId: 1,
      topicId: 2,
      area: "math",
      topic: "Algebra",
      blocks: [],
      chunks: [{ chunkId: 0, state: "failed", reason: "timed out" }],
    } as never);
    expect(rows).toEqual([]);
  });

  it("gives rows only for the extracted blocks when a failed chunk sits beside them", () => {
    const rows = rowsFromScanResult({
      areaId: 1,
      topicId: 2,
      area: "math",
      topic: "Algebra",
      blocks: [{ blockId: "r1", concepts: [] }],
      chunks: [{ chunkId: 0, state: "failed", reason: "timed out" }],
    } as never);
    expect(rows.map((row) => row.blockId)).toEqual(["r1"]);
  });

  it("the rows of a result with a failed chunk render with no row titled 'timed out'", () => {
    const rows = rowsFromScanResult({
      areaId: 1,
      topicId: 2,
      area: "math",
      topic: "Algebra",
      blocks: [{ blockId: "r1", concepts: [] }],
      chunks: [{ chunkId: 0, state: "failed", reason: "timed out" }],
    } as never);
    const panel = document.createElement("div");
    renderPanel(panel, { session, rows, status: { kind: "idle" } }, handlers());
    const labels = [
      ...panel.querySelectorAll("section.scan-results .groups li.rrow span.nm"),
    ].map((node) => node.textContent);
    expect(labels).toEqual(["Algebra"]);
    expect(
      panel.querySelector("section.scan-results")?.textContent,
    ).not.toContain("timed out");
  });
});
