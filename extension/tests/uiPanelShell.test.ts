// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers, type PanelState } from "../src/sidepanel";
import type { Session, SettingsPageHandlers } from "../src/types";
import { button } from "../src/ui/dom";
import { routeScreen } from "../src/ui/panel/router";
import { SCREENS } from "../src/ui/panel/screens";
import { EXAM_MODE_TEXT, INLINE_PENDING_COPY, PIN_TEXT, SCAN_STATUS_COPY, TEXT_CONN_CHECKING, TEXT_CONN_DETAIL, TEXT_OFFLINE_QUEUE, TEXT_SIGNED_OUT, TEXT_SIGNIN } from "../src/ui/strings";
import { renderScanStrip } from "../src/ui/panel/scanStrip";
import { OidcSettingsError } from "../src/oidcSettings";
import { failureMessage } from "../src/ui/failureMessages";
import type { PanelReply } from "../src/messages";
import { signInHandlers } from "../src/sidepanelSignIn";
import { TokenStore, type StorageArea } from "../src/tokenStore";

const session = { baseUrl: "http://localhost:8000", token: "t" };

/**
 * The real sign-in handlers over fakes of the browser APIs. sendMessage resolves with the given reply,
 * or rejects when given an Error (timeout, core offline). notice and draw are spies; a refused sign-in
 * must reach neither. The state is returned so a test can read the kept pendingUrl. previous is the
 * session before the sign-in; stored is the session the token store holds after it (none when omitted).
 * clearSession is a spy: it is returned so a test can count its calls.
 */
function realSignIn(reply: PanelReply | Error, { previous = null, stored }: { previous?: Session | null; stored?: Session } = {}) {
  const notice = vi.fn();
  const draw = vi.fn();
  const state: PanelState = { session: previous, status: { kind: "idle" } };
  const storage: StorageArea = {
    get: vi.fn(async () => (stored === undefined ? {} : { "kata.session": stored })),
    set: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  };
  const clearSession = vi.fn(async () => {});
  const { onSignIn } = signInHandlers({
    api: {
      runtime: {
        sendMessage: vi.fn(async () => {
          if (reply instanceof Error) throw reply;
          return reply;
        }),
      },
      permissions: {
        request: vi.fn(async () => true),
        remove: vi.fn(async () => true),
        onRemoved: { addListener: vi.fn() },
      },
    },
    state,
    tokens: new TokenStore(storage),
    notice,
    draw,
    clearSession,
    loadCourses: vi.fn(async () => {}),
  });
  return { onSignIn, notice, draw, state, clearSession };
}

const OLD_SERVER: Session = { baseUrl: "http://localhost:8000", token: "old" };
const NEW_SERVER: Session = { baseUrl: "http://localhost:9000", token: "new" };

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
    onRetry: vi.fn(async () => {}),
    onShowQueue: vi.fn(),
    onCloseQueue: vi.fn(),
    ...overrides,
  };
}

/** Web Awesome form controls render as custom elements: the value is a property, disabled an attribute. */
type WaInput = HTMLElement & { value: string };

/** Button (native or wa-button) with the given visible text inside root; fails the test when there is none. */
function buttonNamed(root: HTMLElement, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>("button, wa-button")].find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** Text of every element of root matching the selector, in document order. */
function textsOf(root: HTMLElement, selector: string): (string | null)[] {
  return [...root.querySelectorAll(selector)].map((node) => node.textContent);
}

describe("sign-in clears the dropped account's data only on a server change", () => {
  it("clears the previous account once when the server changes, and keeps the new session", async () => {
    const real = realSignIn({ ok: true, data: null }, { previous: OLD_SERVER, stored: NEW_SERVER });

    await real.onSignIn({ baseUrl: NEW_SERVER.baseUrl });

    expect(real.clearSession).toHaveBeenCalledTimes(1);
    expect(real.state.session).toEqual({ baseUrl: NEW_SERVER.baseUrl });
  });

  it("does not clear when the owner signs in again to the same server", async () => {
    const real = realSignIn({ ok: true, data: null }, { previous: OLD_SERVER, stored: OLD_SERVER });

    await real.onSignIn({ baseUrl: OLD_SERVER.baseUrl });

    expect(real.clearSession).not.toHaveBeenCalled();
  });

  it("does not clear on a first sign-in with no previous session", async () => {
    const real = realSignIn({ ok: true, data: null }, { stored: NEW_SERVER });

    await real.onSignIn({ baseUrl: NEW_SERVER.baseUrl });

    expect(real.clearSession).not.toHaveBeenCalled();
  });
});

describe("button helper always carries the btn class", () => {
  it("button('x') has classes btn and x", () => {
    const node = button("label", () => {}, "x");
    expect(node.classList.contains("btn")).toBe(true);
    expect(node.classList.contains("x")).toBe(true);
  });

  it("button without a class still has btn", () => {
    expect(button("y", () => {}).className).toBe("btn");
  });
});

describe("panel shell screens, one test per inventory state", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  describe("sign-in (loading, error, offline)", () => {
    it("loading: shows Signing in... and disables the submit while onSignIn runs", async () => {
      let finish: () => void = () => {};
      const pending = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const h = handlers({ onSignIn: vi.fn(() => pending) });
      renderPanel(root, { session: null, status: { kind: "idle" } }, h);
      root.querySelector<WaInput>('wa-input[name="baseUrl"]')!.value = "https://kata.example.org";
      root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      const submit = root.querySelector<HTMLElement>("wa-button[type='submit']")!;
      // Preact renders the state change on the next tick, so the form updates after the submit event returns.
      await vi.waitFor(() => expect(root.querySelector("p.error")?.textContent).toBe(TEXT_SIGNIN[3]));
      await vi.waitFor(() => expect(submit.hasAttribute("disabled")).toBe(true));
      finish();
      await pending;
      await vi.waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
      expect(root.querySelector("p.error")?.textContent).toBe("");
    });

    it("error: a refused sign-in shows the could-not-sign-in text and keeps the typed URL", async () => {
      const real = realSignIn({ ok: false, error: "HTTP 500 bad code" });
      renderPanel(root, { session: null, status: { kind: "idle" } }, handlers({ onSignIn: real.onSignIn }));
      const server = root.querySelector<WaInput>('wa-input[name="baseUrl"]')!;
      server.value = "https://kata.example.org";
      root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(root.querySelector("p.error")?.textContent).toBe(TEXT_SIGNIN[4]));
      expect(real.state.pendingUrl).toBe("https://kata.example.org");
      expect(root.textContent).not.toContain("HTTP 500 bad code");
    });

    it("error: offline sign-in shows the network table copy, keeps the typed URL and never the raw text", async () => {
      const real = realSignIn({ ok: false, error: "Failed to fetch" });
      renderPanel(root, { session: null, status: { kind: "idle" } }, handlers({ onSignIn: real.onSignIn }));
      root.querySelector<WaInput>('wa-input[name="baseUrl"]')!.value = "https://kata.example.org";
      root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(root.querySelector("p.error")?.textContent).toBe(failureMessage("network").message));
      expect(real.state.pendingUrl).toBe("https://kata.example.org");
      expect(root.textContent).not.toContain("Failed to fetch");
      expect(real.notice).not.toHaveBeenCalled();
      expect(real.draw).not.toHaveBeenCalled();
    });

    it("error: a core that is offline (rejection with core is unreachable) shows the network table copy", async () => {
      const real = realSignIn(new Error("core is unreachable"));
      renderPanel(root, { session: null, status: { kind: "idle" } }, handlers({ onSignIn: real.onSignIn }));
      root.querySelector<WaInput>('wa-input[name="baseUrl"]')!.value = "https://kata.example.org";
      root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(root.querySelector("p.error")?.textContent).toBe(failureMessage("network").message));
      expect(real.state.pendingUrl).toBe("https://kata.example.org");
      expect(real.notice).not.toHaveBeenCalled();
    });

    it("error: a timeout shows the network table copy (rejection from sendMessage, real path)", async () => {
      const timeout = Object.assign(new Error("The operation timed out"), { name: "TimeoutError" });
      const real = realSignIn(timeout);
      renderPanel(root, { session: null, status: { kind: "idle" } }, handlers({ onSignIn: real.onSignIn }));
      root.querySelector<WaInput>('wa-input[name="baseUrl"]')!.value = "https://kata.example.org";
      root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(root.querySelector("p.error")?.textContent).toBe(failureMessage("network").message));
      expect(root.textContent).not.toContain("The operation timed out");
      expect(real.notice).not.toHaveBeenCalled();
      expect(real.draw).not.toHaveBeenCalled();
    });

    it("error: a settings error shows its own text (rejection from sendMessage, real path)", async () => {
      const settings = new OidcSettingsError("core OIDC settings lack issuer");
      const real = realSignIn(settings);
      renderPanel(root, { session: null, status: { kind: "idle" } }, handlers({ onSignIn: real.onSignIn }));
      root.querySelector<WaInput>('wa-input[name="baseUrl"]')!.value = "https://kata.example.org";
      root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(root.querySelector("p.error")?.textContent).toBe("core OIDC settings lack issuer"));
      expect(real.notice).not.toHaveBeenCalled();
    });

    it("error: after a refused sign-in the submit is enabled again and the FAILED text stays on the form", async () => {
      const real = realSignIn({ ok: false, error: "HTTP 500" });
      renderPanel(root, { session: null, status: { kind: "idle" } }, handlers({ onSignIn: real.onSignIn }));
      root.querySelector<WaInput>('wa-input[name="baseUrl"]')!.value = "https://kata.example.org";
      root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      const submit = root.querySelector<HTMLElement>("wa-button[type='submit']")!;
      await vi.waitFor(() => expect(root.querySelector("form.signin p.error")?.textContent).toBe(TEXT_SIGNIN[4]));
      expect(submit.hasAttribute("disabled")).toBe(false);
    });


    it("shows the heading and the field labels of the inventory", () => {
      renderPanel(root, { session: null, status: { kind: "idle" } }, handlers());
      expect(root.querySelector("form.signin h2")?.textContent).toBe(TEXT_SIGNIN[0]);
      expect(textsOf(root, "form.signin label")).toEqual([TEXT_SIGNIN[1]]);
    });
  });

  describe("signed-out (error)", () => {
    it("shows the notice, the status line and a Sign in button that opens the form", async () => {
      const state: PanelState = { session: null, status: { kind: "error", reason: "auth" } };
      renderPanel(root, state, handlers());
      expect(root.querySelector("div.signed-out p")?.textContent).toBe(TEXT_SIGNED_OUT[0]);
      expect(root.querySelector("p.status")?.textContent).toBe("Sign-in failed or expired");
      expect(root.querySelector("form.signin")).toBeNull();
      buttonNamed(root, TEXT_SIGNED_OUT[1]).click();
      await vi.waitFor(() => expect(root.querySelector("form.signin")).not.toBeNull());
      expect(root.querySelector("div.signed-out")).toBeNull();
    });
  });

  describe("connection detail (connected, offline, error)", () => {
    const connected = (link: { serverUp: boolean; unsynced: number }): PanelState => ({
      session,
      status: { kind: "idle" },
      link,
    });

    it("header chip with no link state shows the neutral Checking label, not Connected", () => {
      renderPanel(root, { session, status: { kind: "idle" } }, handlers());
      const chip = root.querySelector("div.panel-head .connind")?.getAttribute("aria-label");
      expect(chip).toBe(TEXT_CONN_CHECKING);
      expect(chip).not.toBe(TEXT_CONN_DETAIL[0]);
    });

    it("header chip with serverUp false shows Server down, not Connected", () => {
      renderPanel(root, connected({ serverUp: false, unsynced: 0 }), handlers());
      expect(root.querySelector("div.panel-head .connind")?.getAttribute("aria-label")).toBe(TEXT_CONN_DETAIL[1]);
    });

    it("header chip with serverUp true shows Connected", () => {
      renderPanel(root, connected({ serverUp: true, unsynced: 0 }), handlers());
      expect(root.querySelector("div.panel-head .connind")?.getAttribute("aria-label")).toBe(TEXT_CONN_DETAIL[0]);
    });

    it("header Focus mode button: aria-pressed follows focus state and a click calls onFocusToggle", () => {
      const onFocusToggle = vi.fn();
      renderPanel(root, { ...connected({ serverUp: true, unsynced: 0 }), focusEnds: Date.now() + 60_000 }, { ...handlers(), onFocusToggle });
      const button = root.querySelector<HTMLElement>("div.panel-head wa-button.focus-toggle");
      expect(button?.getAttribute("aria-pressed")).toBe("true");
      button?.click();
      expect(onFocusToggle).toHaveBeenCalledTimes(1);
    });

    it("header Focus mode button: an ended or unset focus time reads as off", () => {
      renderPanel(root, { ...connected({ serverUp: true, unsynced: 0 }), focusEnds: Date.now() - 1 }, { ...handlers(), onFocusToggle: vi.fn() });
      expect(root.querySelector("div.panel-head wa-button.focus-toggle")?.getAttribute("aria-pressed")).toBe("false");
      renderPanel(root, connected({ serverUp: true, unsynced: 0 }), { ...handlers(), onFocusToggle: vi.fn() });
      expect(root.querySelector("div.panel-head wa-button.focus-toggle")?.getAttribute("aria-pressed")).toBe("false");
    });

    it("exam mode switch: sits in the header row, not above the tab bar, and a click calls onExamModeToggle", () => {
      const onExamModeToggle = vi.fn();
      renderPanel(root, { ...connected({ serverUp: true, unsynced: 0 }), examMode: false }, { ...handlers(), onExamModeToggle });
      const toggle = root.querySelector<HTMLElement>("wa-switch.exam-mode-switch");
      expect(toggle?.closest("div.panel-head")).not.toBeNull();
      expect(toggle?.hasAttribute("checked")).toBe(false);
      toggle?.click();
      expect(onExamModeToggle).toHaveBeenCalledWith(true);
    });

    it("exam mode switch: the helper line shows only while exam mode is on", () => {
      renderPanel(root, { ...connected({ serverUp: true, unsynced: 0 }), examMode: false }, { ...handlers(), onExamModeToggle: vi.fn() });
      expect(root.querySelector("p.em-switch-effect")).toBeNull();
      renderPanel(root, { ...connected({ serverUp: true, unsynced: 0 }), examMode: true }, { ...handlers(), onExamModeToggle: vi.fn() });
      expect(root.querySelector("p.em-switch-effect")?.textContent).toBe(EXAM_MODE_TEXT.switchEffect);
    });

    it("exam mode switch: no switch is drawn when the panel has no exam toggle handler", () => {
      renderPanel(root, connected({ serverUp: true, unsynced: 0 }), handlers());
      expect(root.querySelector("wa-switch.exam-mode-switch")).toBeNull();
    });

    it("connected: shows Connected with no retry button", () => {
      renderPanel(root, connected({ serverUp: true, unsynced: 0 }), handlers());
      expect(root.querySelector("div.panel-head .connind")?.getAttribute("aria-label")).toBe(TEXT_CONN_DETAIL[0]);
      expect(root.querySelector("div.conn-detail p.conn-state")).toBeNull();
      expect(root.querySelector("wa-button.retry-now")).toBeNull();
    });

    it("offline: shows Server down with the unsynced count, the scan note, Retry now and Show unsynced marks", () => {
      const h = handlers();
      renderPanel(root, connected({ serverUp: false, unsynced: 3 }), h);
      expect(root.querySelector("div.panel-head .connind")?.getAttribute("aria-label")).toBe(
        INLINE_PENDING_COPY.serverDownUnsynced.replace("{n}", "3"),
      );
      expect(root.querySelector("div.conn-detail p.conn-note")?.textContent).toBe(TEXT_CONN_DETAIL[4]);
      buttonNamed(root, TEXT_CONN_DETAIL[2]).click();
      expect(h.onRetry).toHaveBeenCalledTimes(1);
      buttonNamed(root, TEXT_CONN_DETAIL[3]).click();
      expect(h.onShowQueue).toHaveBeenCalledTimes(1);
    });

    it("error: shows plain Server down when no marks wait", () => {
      renderPanel(root, connected({ serverUp: false, unsynced: 0 }), handlers());
      expect(root.querySelector("div.panel-head .connind")?.getAttribute("aria-label")).toBe(TEXT_CONN_DETAIL[1]);
      expect(root.querySelector("wa-button.show-queue")).toBeNull();
    });
  });

  it("header holds one status and no server controls; the settings connection page holds both buttons", () => {
    renderPanel(root, { session, status: { kind: "idle" }, link: { serverUp: true, unsynced: 0 } }, handlers());
    expect(root.querySelectorAll("div.panel-head .connind")).toHaveLength(1);
    expect(root.querySelector("div.panel-head wa-button.change-server")).toBeNull();
    expect(root.querySelector("div.panel-head wa-button.disconnect")).toBeNull();
    const pages: SettingsPageHandlers = {
      open: vi.fn(() => Promise.resolve()),
      onRemoveSite: vi.fn(() => Promise.resolve()),
      onAddSite: vi.fn(() => Promise.resolve()),
      onToggleJokes: vi.fn(() => Promise.resolve()),
      onJokeInterval: vi.fn(() => Promise.resolve()),
      onTheme: vi.fn(() => Promise.resolve()),
      onSignOutOpen: vi.fn(),
      onSignOutCancel: vi.fn(),
      onSignOutConfirm: vi.fn(() => Promise.resolve()),
      onChangeServer: vi.fn(),
      onDisconnect: vi.fn(),
      onBack: vi.fn(),
    };
    renderPanel(
      root,
      {
        session,
        status: { kind: "idle" },
        tab: "settings",
        ignored: [],
        settings: { sites: [], jokesEnabled: true, jokeIntervalHours: 2, theme: "system" },
        settingsPage: "connection",
      },
      handlers({ settingsPages: pages }),
    );
    expect(root.querySelector(".settings-connection wa-button.change-server")).not.toBeNull();
    expect(root.querySelector(".settings-connection wa-button.disconnect")).not.toBeNull();
  });

  describe("offline queue (empty, offline)", () => {
    it("empty: shows the title, Nothing waiting to sync. and Back, which calls onCloseQueue", () => {
      const h = handlers();
      renderPanel(root, { session, status: { kind: "idle" }, queue: [] }, h);
      expect(root.querySelector("section.offline-queue h2")?.textContent).toBe(TEXT_OFFLINE_QUEUE[0]);
      expect(root.querySelector("p.empty")?.textContent).toBe(TEXT_OFFLINE_QUEUE[1]);
      expect(root.querySelector("ul")).toBeNull();
      buttonNamed(root, TEXT_OFFLINE_QUEUE[7]).click();
      expect(h.onCloseQueue).toHaveBeenCalledTimes(1);
    });

    it("offline: lists each mark with its Not synced or Synced badge in send order", () => {
      const queue = [
        { label: "pan", state: "known" as const, time: "09:00", synced: false },
        { label: "queso", state: "learning" as const, time: "09:01", synced: true },
      ];
      const h = handlers();
      renderPanel(root, { session, status: { kind: "idle" }, queue }, h);
      expect(textsOf(root, "li.queued-mark span.label")).toEqual(["pan", "queso"]);
      expect(textsOf(root, "li.queued-mark wa-badge.badge")).toEqual([TEXT_OFFLINE_QUEUE[2], TEXT_OFFLINE_QUEUE[3]]);
      expect(textsOf(root, "section.offline-queue p.note")).toEqual([TEXT_OFFLINE_QUEUE[4], TEXT_OFFLINE_QUEUE[5]]);
      buttonNamed(root, TEXT_OFFLINE_QUEUE[6]).click();
      expect(h.onRetry).toHaveBeenCalledTimes(1);
    });
  });

  it("routeScreen draws the screen named by its id", () => {
    const screen = routeScreen("conn-detail", { serverUp: true, unsynced: 0 }, handlers());
    expect(screen.firstElementChild?.className).toBe("conn-detail");
  });

  it("the panel router draws through the full screen registry", () => {
    const screen = routeScreen("offline-queue", { marks: [] }, handlers());
    expect(screen.firstElementChild?.className).toBe("offline-queue");
    expect(screen.querySelector("p.empty")?.textContent).toBe(TEXT_OFFLINE_QUEUE[1]);
    expect(typeof SCREENS["conn-detail"]).toBe("function");
  });

  it("review: rows without an area group under the Other concepts heading", () => {
    const row = { conceptId: 1, label: "Loose", state: null, evidence: "" };
    const screen = routeScreen("review", { rows: [row], sort: { sort: "name", order: "asc" } }, handlers());
    const summaries = textsOf(screen, "details.review-area > summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.startsWith("Other concepts (1)")).toBe(true);
  });

  it("review: an empty list shows No concepts to review", () => {
    const screen = routeScreen("review", { rows: [], sort: { sort: "name", order: "asc" } }, handlers());
    expect(screen.querySelector("p")?.textContent).toBe("No concepts to review");
  });

  it("tab bar: only the current tab is marked selected, not the first one", () => {
    const root = document.createElement("div");
    renderPanel(root, { session, status: { kind: "idle" }, tab: "tracks" }, handlers());
    const selected = [...root.querySelectorAll("nav.tabs wa-tab")].map((tab) => tab.getAttribute("aria-selected"));
    expect(selected).toEqual(["false", "false", "true", "false"]);
    expect(root.querySelector("nav.tabs wa-tab[aria-current]")?.classList.contains("tab-tracks")).toBe(true);
    expect(root.querySelector("nav.tabs wa-tab.tab-tracks")?.getAttribute("aria-selected")).toBe("true");
  });

  it("tab index: the tab bar lists today, scan, tracks, review in that order", () => {
    const root = document.createElement("div");
    renderPanel(root, { session, status: { kind: "idle" }, tab: "scan" }, handlers());
    const order = [...root.querySelectorAll("nav.tabs wa-tab")].map((tab) =>
      tab.className.split(" ").find((c) => c.startsWith("tab-")),
    );
    expect(order).toEqual(["tab-today", "tab-scan", "tab-tracks", "tab-review"]);
  });

  it("header: the Settings button opens the settings tab and is not a tab", () => {
    const root = document.createElement("div");
    const onTab = vi.fn();
    renderPanel(root, { session, status: { kind: "idle" }, tab: "scan" }, { ...handlers(), onTab });
    expect(root.querySelector("nav.tabs wa-tab.tab-settings")).toBeNull();
    root.querySelector<HTMLElement>(".panel-head wa-button.open-settings")!.click();
    expect(onTab).toHaveBeenCalledWith("settings");
  });

  it("header: the Settings button is the current page on the settings home only", () => {
    const root = document.createElement("div");
    const current = (state: Partial<PanelState>): string | null | undefined => {
      renderPanel(root, { session, status: { kind: "idle" }, ...state }, handlers());
      return root.querySelector(".panel-head wa-button.open-settings")?.getAttribute("aria-current");
    };
    expect(current({ tab: "settings" })).toBe("page");
    expect(current({ tab: "settings", settingsPage: "models" })).toBeNull();
    expect(current({ tab: "scan" })).toBeNull();
  });

  it("scan strip: state, chunk and model parts are joined by a separator", () => {
    const chunk = { chunkId: 0, state: "done" as const, index: 0, total: 1, provider: "ollama", model: "m" };
    const strip = renderScanStrip({ running: false, chunks: [chunk], onStop: () => {}, onRetryChunk: () => {} });
    const state = strip.querySelector(".scan-strip-state")?.textContent ?? "";
    const chunkText = strip.querySelector(".scan-strip-chunk")?.textContent ?? "";
    expect(state).toBe(SCAN_STATUS_COPY.state.done);
    expect(strip.textContent).toContain(`${state} · ${chunkText}`);
  });
});
