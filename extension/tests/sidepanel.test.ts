// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  renderPanel,
  type PanelHandlers,
  type PanelState,
} from "../src/sidepanel";
import type { SettingsPageHandlers } from "../src/types";
import type { StudyProfileOut } from "../src/coreClientStudy";
import { MOUNTED_SETTINGS_PAGES } from "../src/ui/panel/settingsHome";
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
      // One row per mounted page, plus the transcript link row, which the home draws with an open session.
      expect(root.querySelectorAll("li.settings-row")).toHaveLength(
        MOUNTED_SETTINGS_PAGES.length + 1,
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

describe("settings home notifications switch", () => {
  let root: HTMLElement;

  const PROFILE: StudyProfileOut = {
    daily_cap: 30,
    daily_minutes: 20,
    interval_bias: 1,
    notify: false,
    seconds_per_item: 20,
    target_retention: 0.8,
  };

  function homeState(): PanelState {
    return {
      session,
      status: { kind: "idle" },
      tab: "settings",
      studyProfile: PROFILE,
    };
  }

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    root.remove();
  });

  it("draws the notifications switch on the settings home through the panel", () => {
    renderPanel(root, homeState(), handlers());
    expect(root.querySelector(".settings-home .settings-notify-switch")).not.toBeNull();
  });

  it("hides the switch while the profile is not loaded", () => {
    const state = homeState();
    state.studyProfile = undefined;
    renderPanel(root, state, handlers());
    expect(root.querySelector(".settings-home .settings-notify-switch")).toBeNull();
  });

  it("requests permission from the click and saves notify true through the study profile call", async () => {
    const requestPermission = vi.fn(async (): Promise<NotificationPermission> => "granted");
    vi.stubGlobal("Notification", { requestPermission });
    const fetchSpy = vi.fn(
      async (_input: string, _init?: RequestInit): Promise<Response> =>
        new Response(JSON.stringify({ ...PROFILE, notify: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    renderPanel(root, homeState(), handlers());
    const sw = root.querySelector(".settings-notify-switch");
    if (sw === null) throw new Error("no notify switch on the settings home");
    sw.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(requestPermission).toHaveBeenCalledTimes(1);
    const call = fetchSpy.mock.calls[0];
    if (call === undefined) throw new Error("no fetch call recorded");
    const [input, init] = call;
    expect(new URL(input).pathname).toBe("/v1/study/profile");
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toMatchObject({ notify: true });
    await vi.waitFor(() =>
      expect(sw.getAttribute("aria-checked")).toBe("true"),
    );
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
      { session: null, status: { kind: "idle" } },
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
    renderPanel(root, { session: null, status: { kind: "idle" } }, h);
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
    renderPanel(root, { session: null, status: { kind: "idle" } }, h);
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
      { session, status: { kind: "idle" } },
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
      { session, status: { kind: "idle" }, changing: true },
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
        status: { kind: "notice", text: "core is unreachable" },
      },
      handlers(),
    );
    expect(root.querySelector("p.status")?.textContent).toBe(
      "core is unreachable",
    );
  });

  it("shows the status line for scanning and partial", () => {
    const status = (s: PanelState["status"]) => {
      renderPanel(root, { session, status: s }, handlers());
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
      { session, status: { kind: "error", reason: "timeout" } },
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
      { session, status: { kind: "error", reason: "auth" } },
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
    renderPanel(root, { session: null, status: { kind: "idle" } }, h);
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
    renderPanel(root, { session: null, status: { kind: "idle" } }, h);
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
      { session: null, status: { kind: "error", reason: "auth" } },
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
      { session: null, status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("p.status")).toBeNull();
  });

  it("signed in with idle status and no graph shows the empty state", () => {
    renderPanel(
      root,
      { session, status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("p.empty")?.textContent).toBe(
      TEXT_SCAN_RESULTS[27],
    );
    expect(root.querySelector("section.group")).toBeNull();
  });

  it("shows the tab bar and the Scan page button only in the connected view", () => {
    renderPanel(
      root,
      { session: null, status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector("button.scan-page")).toBeNull();
    expect(root.querySelector("nav.tabs")).toBeNull();
    renderPanel(
      root,
      { session: session, status: { kind: "idle" } },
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
    renderPanel(root, { session, status: { kind: "idle" } }, h);
    root.querySelector<HTMLButtonElement>("button.scan-page")!.click();
    expect(h.onScan).toHaveBeenCalledTimes(1);
  });

  it("keeps Scan page enabled while a scan is in flight: the jobs line shows the scan", () => {
    renderPanel(
      root,
      { session, status: { kind: "scanning" } },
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
    renderPanel(root, { session, status: { kind: "idle" } }, h);
    for (const tab of ["review", "courses", "tracks", "scan"]) {
      root.querySelector<HTMLElement>(`nav.tabs wa-tab.tab-${tab}`)!.click();
      expect(h.onTab).toHaveBeenLastCalledWith(tab);
    }
    expect(h.onTab).toHaveBeenCalledTimes(4);
  });

  it("draws the review rows when state.review is set and marks the Review tab", () => {
    const state: PanelState = {
      session,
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
    const base = { session, status: { kind: "idle" } } as const;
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
    // A mounted form keeps its text, so the new prefill shows on a new mount: use a second root.
    const second = document.createElement("main");
    document.body.append(second);
    try {
      renderPanel(second, state, handlers());

      expect(
        second.querySelector<HTMLInputElement>('wa-input[name="baseUrl"]')?.value,
      ).toBe("https://new.example");
    } finally {
      second.remove();
    }
  });

  it("keeps text typed in the sign-in base URL field when pendingUrl changes", () => {
    const state: PanelState = {
      session: null,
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
    ).toBe("https://typed.example");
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
