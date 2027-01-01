// @ts-nocheck
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";
import {
  afterAll,
  beforeAll,
  beforeEach,
  afterEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { PANEL_CSS } from "../src/ui/panelCss";
import {
  bootPanel,
  mountPanelStyle,
  type OriginsRequest,
  type PanelChromeLike,
} from "../src/sidepanelBoot";
import type { PanelMessage, PanelReply } from "../src/messages";
import { CoreClient, type GraphPageOut } from "../src/coreClient";
import { SETTINGS_KEYS } from "../src/settingsStore";
import { KEEPALIVE_PORT_NAME } from "../src/config";
import type { PanelHandlers, PanelState } from "../src/sidepanel";
import type { StorageArea } from "../src/tokenStore";
import { MONTH_LIMIT_KEY } from "../src/prices";
import {
  COURSE_VERSION_LABEL,
  PIN_TEXT,
  REVIEW_TEXT,
  SCAN_STATUS_COPY,
  TEXT_COURSE_DETAIL,
  TEXT_COURSE_PAGE,
  TEXT_SIGNIN,
  TEXT_COURSES_TAB,
  TEXT_EXAM_RESULT_ENTRY,
  TEXT_SCAN_RESULTS,
} from "../src/ui/strings";
import { failureMessage } from "../src/ui/failureMessages";

/** The handlers bootPanel hands to renderPanel; the courses regenerate action has no other DOM entry point yet. */
const captured = vi.hoisted(() => ({
  handlers: undefined as PanelHandlers | undefined,
}));
vi.mock("../src/sidepanel", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/sidepanel")>();
  return {
    ...original,
    renderPanel: (
      root: HTMLElement,
      state: PanelState,
      handlers: PanelHandlers,
    ) => {
      captured.handlers = handlers;
      original.renderPanel(root, state, handlers);
    },
  };
});

/** `npm --prefix extension test` runs with the extension folder as cwd. */
const EXTENSION_DIR = process.cwd();
/** The build runs tsc and esbuild; allow it a generous window on a cold cache. */
const BUILD_TIMEOUT_MS = 120_000;
const PAGE = "sidepanel.html";
/** Output root of the build this file runs; removed when the file ends, so extension/dist is never written. */
const DIST_ROOT = mkdtempSync(join(tmpdir(), "kata-panel-dist-"));
/** Environment for `npm run build`: the build writes into DIST_ROOT. */
// Literal name of DIST_DIR_ENV in build/build.mjs: importing that module here would load esbuild under jsdom.
const BUILD_ENV = { ...process.env, KATA_EXTENSION_DIST_DIR: DIST_ROOT };
afterAll(() => {
  rmSync(DIST_ROOT, { recursive: true, force: true });
});

/** Reads sidepanel.html and parses it; scripts are read from the parsed document. */
function parsedPage(): Document {
  const html = readFileSync(join(EXTENSION_DIR, PAGE), "utf8");
  return new DOMParser().parseFromString(html, "text/html");
}

/** Clicks a wa-button host by dispatching a click event on it; the tests call this instead of click(). Throws on null, as the `!` calls did. */
function clickHost(host: Element | null): void {
  host!.dispatchEvent(new MouseEvent("click"));
}

/** In-memory storage area with the StorageArea shape. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea {
  const items = new Map<string, unknown>(Object.entries(initial));
  return {
    async get(key) {
      return items.has(key) ? { [key]: items.get(key) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

/** Fake origin permissions: request answers `granted`, remove records calls, `fire` runs onRemoved listeners. */
function fakePermissions(granted = true) {
  const request = vi.fn(async (_request: OriginsRequest) => granted);
  const remove = vi.fn(async (_request: OriginsRequest) => true);
  const listeners: Array<(removed: { origins?: string[] }) => void> = [];
  const onRemoved = {
    addListener: (listener: (removed: { origins?: string[] }) => void) =>
      void listeners.push(listener),
  };
  const fire = (origins: string[]) =>
    listeners.forEach((listener) => listener({ origins }));
  return { request, remove, onRemoved, fire };
}

/** Fake chrome for the side panel page: storage with the given session, a stubbed message reply and fake permissions. */
/** OIDC token set of a signed-in panel; the expiry is far enough away that no refresh starts. */
const OIDC_TOKENS = {
  accessToken: "acc",
  refreshToken: "ref",
  expiresAt: Date.now() + 3600_000,
};

function fakeChrome(
  reply: PanelReply = { ok: true },
  session: unknown = null,
  permissions = fakePermissions(),
) {
  const sendMessage = vi.fn(async (_message: PanelMessage) => reply);
  // A stored session counts as signed in only with its OIDC tokens (see bootPanel).
  const items = session
    ? { "kata.session": session, "kata.oidc": OIDC_TOKENS }
    : {};
  const api: PanelChromeLike = {
    runtime: { sendMessage },
    storage: { local: memoryArea(items) },
    permissions,
  };
  return { api, sendMessage, permissions };
}

/** Fills and submits the first-run form (or the change form) with the given values. */
function submitSignIn(panel: HTMLElement, baseUrl: string): void {
  const form = panel.querySelector("form.signin") as HTMLFormElement;
  (form.querySelector("wa-input") as HTMLInputElement).value = baseUrl;
  form.dispatchEvent(new Event("submit", { cancelable: true }));
}

describe("mountPanelStyle", () => {
  it("appends one style element with the panel CSS to the document head", () => {
    const before = document.head.querySelectorAll("style").length;
    const style = mountPanelStyle(document);
    try {
      expect(document.head.querySelectorAll("style")).toHaveLength(before + 1);
      expect(style.parentElement).toBe(document.head);
      expect(PANEL_CSS.length).toBeGreaterThan(0);
      // The Web Awesome theme import comes first, then the panel CSS (tokens last so they win).
      expect(style.textContent).toBe(
        `@import url("webawesome/styles/themes/default.css");\n${PANEL_CSS}`,
      );
    } finally {
      style.remove();
    }
  });
});

describe("sidepanel.html", () => {
  // Read and parsed once for the group; the tests only query it.
  let page: Document;

  beforeAll(() => {
    page = parsedPage();
  });

  it("has no inline script: every script element has a src", () => {
    const scripts = Array.from(page.querySelectorAll("script"));
    expect(scripts.length).toBeGreaterThan(0);
    for (const script of scripts) {
      expect(script.getAttribute("src")).toMatch(/^[\w.-]+\.js$/);
      expect(script.textContent?.trim()).toBe("");
    }
  });

  it("has no inline style: panel CSS comes from panelCss.ts via the boot script", () => {
    expect(page.querySelectorAll("style")).toHaveLength(0);
  });

  it("loads the boot script as an external module", () => {
    const script = page.querySelector("script[src]");
    expect(script?.getAttribute("type")).toBe("module");
    expect(script?.getAttribute("src")).toBe("sidepanelBoot.js");
  });
});

describe("built side panel boot script", () => {
  beforeAll(() => {
    execSync("npm run build", {
      cwd: EXTENSION_DIR,
      stdio: "pipe",
      env: BUILD_ENV,
    });
  }, BUILD_TIMEOUT_MS);

  it("the file referenced by sidepanel.html exists after build", () => {
    const src =
      parsedPage().querySelector("script[src]")?.getAttribute("src") ?? "";
    for (const browser of ["firefox", "chrome"]) {
      expect(existsSync(join(DIST_ROOT, browser, src))).toBe(true);
    }
  });
});

describe("bootPanel", () => {
  let root: HTMLElement;

  beforeEach(() => {
    // No test of bootPanel opens a real connection: a background request (the settings tab's study profile) fails at once.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
  });

  afterEach(() => {
    root?.remove();
    vi.unstubAllGlobals();
  });

  function mountPoint(): HTMLElement {
    root = document.createElement("main");
    root.id = "panel";
    document.body.append(root);
    return root;
  }

  it("shows the sign-in form when there is no stored session", async () => {
    const { api } = fakeChrome();
    await bootPanel(mountPoint(), api);
    expect(root.querySelector("form.signin")).not.toBeNull();
  });

  it("starts the panel keepalive port, and closing the panel disconnects it", async () => {
    const { api } = fakeChrome();
    const port = {
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onDisconnect: { addListener: vi.fn() },
    };
    const connect = vi.fn((_info: { name: string }) => port);
    api.runtime.connect = connect;
    await bootPanel(mountPoint(), api);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith({ name: KEEPALIVE_PORT_NAME });
    expect(port.disconnect).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pagehide"));
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it("shows the sign-in form when a session is stored but no OIDC token is", async () => {
    const { api: full } = fakeChrome({ ok: true });
    const api: PanelChromeLike = {
      ...full,
      storage: {
        local: memoryArea({
          "kata.session": { baseUrl: "http://localhost:8000" },
        }),
      },
    };
    await bootPanel(mountPoint(), api);
    expect(root.querySelector("form.signin")).not.toBeNull();
  });

  it("shows the status and empty state when a session is stored", async () => {
    const { api } = fakeChrome(
      { ok: true },
      { baseUrl: "http://localhost:8000", token: "t" },
    );
    await bootPanel(mountPoint(), api);
    expect(root.querySelector("form.signin")).toBeNull();
    expect(root.querySelector(".empty")?.textContent).toBe(
      TEXT_SCAN_RESULTS[26],
    );
  });

  it("requests the server origin, then sends only the server URL to the background", async () => {
    const { api, sendMessage, permissions } = fakeChrome({ ok: true });
    await bootPanel(mountPoint(), api);
    submitSignIn(root, "https://kata.example.org/");
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "panel:signIn",
        input: { baseUrl: "https://kata.example.org" },
      }),
    );
    expect(permissions.request).toHaveBeenCalledWith({
      origins: ["https://kata.example.org/*"],
    });
    expect(permissions.request.mock.invocationCallOrder[0]).toBeLessThan(
      sendMessage.mock.invocationCallOrder[0],
    );
  });

  it("a refused permission shows the denied text, stores nothing and sends no sign-in", async () => {
    const { api, sendMessage, permissions } = fakeChrome(
      { ok: true },
      null,
      fakePermissions(false),
    );
    await bootPanel(mountPoint(), api);
    submitSignIn(root, "https://kata.example.org");
    await vi.waitFor(() =>
      expect(root.querySelector("p.status")?.textContent).toMatch(
        /not granted/,
      ),
    );
    expect(permissions.request).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(root.querySelector("form.signin")).not.toBeNull();
  });

  it("a rejected permission request shows the denied text, stores nothing and sends no sign-in", async () => {
    const rejecting = {
      ...fakePermissions(),
      request: vi.fn(async (_request: OriginsRequest) => {
        throw new Error("origin pattern is not listed in the manifest");
      }),
    };
    const { api, sendMessage } = fakeChrome({ ok: true }, null, rejecting);
    await bootPanel(mountPoint(), api);
    submitSignIn(root, "https://kata.example.org");
    await vi.waitFor(() =>
      expect(root.querySelector("p.status")?.textContent).toMatch(
        /not granted/,
      ),
    );
    expect(rejecting.request).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(root.querySelector("form.signin")).not.toBeNull();
  });

  it("an invalid URL shows its reason and asks for no permission", async () => {
    const { api, sendMessage, permissions } = fakeChrome();
    await bootPanel(mountPoint(), api);
    submitSignIn(root, "not a url");
    await vi.waitFor(() =>
      expect(root.querySelector("p.status")?.textContent).toBe(
        "server URL is not a valid URL",
      ),
    );
    expect(permissions.request).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("shows the mapped sign-in text, never the background error, when sign-in is refused and releases the new origin", async () => {
    const { api, permissions } = fakeChrome({
      ok: false,
      error: "core rejected the credentials",
    });
    await bootPanel(mountPoint(), api);
    submitSignIn(root, "https://kata.example.org");
    await vi.waitFor(() =>
      expect(root.querySelector("form.signin p.error")?.textContent).toBe(
        TEXT_SIGNIN[4],
      ),
    );
    expect(root.textContent).not.toContain("core rejected the credentials");
    expect(root.querySelector("form.signin")).not.toBeNull();
    expect(permissions.remove).toHaveBeenCalledWith({
      origins: ["https://kata.example.org/*"],
    });
  });

  it("a refused first sign-in re-fills the URL the owner typed", async () => {
    const { api } = fakeChrome({ ok: false, error: "core is unreachable" });
    await bootPanel(mountPoint(), api);
    submitSignIn(root, "https://kata.example.org");
    await vi.waitFor(() =>
      expect(root.querySelector("form.signin p.error")?.textContent).toBe(
        failureMessage("network").message,
      ),
    );
    expect(root.querySelector<HTMLInputElement>("wa-input")!.value).toBe(
      "https://kata.example.org",
    );
  });

  it("a late background redraw keeps the sign-in error and the typed URL on the change form", async () => {
    // The settings tab's study profile request stays pending until the test settles it, as a slow core would.
    let rejectProfile: (reason: Error) => void = () => {};
    let profileSettled = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        new Promise<Response>((_resolve, reject) => {
          rejectProfile = reject;
        }).finally(() => {
          profileSettled = true;
        }),
      ),
    );
    const { api } = fakeChrome(
      { ok: false, error: "core is unreachable" },
      signedIn,
    );
    await bootPanel(mountPoint(), api);
    await openConnectionPage();
    root.querySelector<HTMLElement>("wa-button.change-server")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector("form.signin")).not.toBeNull(),
    );
    submitSignIn(root, "https://kata.example.org");
    await vi.waitFor(() =>
      expect(root.querySelector("form.signin p.error")?.textContent).toBe(
        failureMessage("network").message,
      ),
    );
    rejectProfile(new TypeError("fetch failed"));
    // The redraw follows the rejection in microtasks only: once the flag is set and waitFor polls again, it has run.
    await vi.waitFor(() => expect(profileSettled).toBe(true));
    expect(root.querySelector("form.signin p.error")?.textContent).toBe(
      failureMessage("network").message,
    );
    expect(root.querySelector<HTMLInputElement>("wa-input")!.value).toBe(
      "https://kata.example.org",
    );
  });

  it("a cancelled change drops the typed URL: the next Change server prefills the session's", async () => {
    const { api } = fakeChrome(
      { ok: false, error: "core is unreachable" },
      signedIn,
    );
    await bootPanel(mountPoint(), api);
    await openConnectionPage();
    root.querySelector<HTMLElement>("wa-button.change-server")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector("form.signin")).not.toBeNull(),
    );
    submitSignIn(root, "https://kata.example.org");
    await vi.waitFor(() =>
      expect(root.querySelector("form.signin p.error")?.textContent).toBe(
        failureMessage("network").message,
      ),
    );
    [...root.querySelectorAll<HTMLElement>("button, wa-button")]
      .find((b) => b.textContent === "Cancel")!
      .click();
    await vi.waitFor(() =>
      expect(
        root.querySelector(".settings-connection .origin")?.textContent,
      ).toContain("http://localhost:8000"),
    );
    root.querySelector<HTMLElement>("wa-button.change-server")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector("form.signin")).not.toBeNull(),
    );
    expect(root.querySelector<HTMLInputElement>("wa-input")!.value).toBe(
      "http://localhost:8000",
    );
  });

  it("shows the mapped text for each server error the background sends, never the raw text", async () => {
    const cases: Array<[string, string]> = [
      ["core is unreachable", failureMessage("network").message],
      ["address does not answer as a kata core", TEXT_SIGNIN[4]],
    ];
    for (const [error, text] of cases) {
      const { api } = fakeChrome({ ok: false, error });
      await bootPanel(mountPoint(), api);
      submitSignIn(root, "https://kata.example.org");
      await vi.waitFor(() =>
        expect(root.querySelector("form.signin p.error")?.textContent).toBe(
          text,
        ),
      );
      expect(root.textContent).not.toContain(error);
      root.remove();
    }
  });

  it("Disconnect removes the session origin, sends panel:disconnect and draws first-run", async () => {
    const { api, sendMessage, permissions } = fakeChrome(
      { ok: true },
      signedIn,
    );
    await bootPanel(mountPoint(), api);
    await openConnectionPage();
    root.querySelector<HTMLElement>("wa-button.disconnect")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector("form.signin")).not.toBeNull(),
    );
    expect(permissions.remove).toHaveBeenCalledWith({
      origins: ["http://localhost:8000/*"],
    });
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:disconnect" });
    expect(root.querySelector<HTMLInputElement>("wa-input")!.value).toBe("");
  });

  it("a refused disconnect keeps the origin permission and the session on screen", async () => {
    const { api, sendMessage, permissions } = fakeChrome(
      { ok: false, error: "x" },
      signedIn,
    );
    await bootPanel(mountPoint(), api);
    await openConnectionPage();
    root.querySelector<HTMLElement>("wa-button.disconnect")!.click();
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({ type: "panel:disconnect" }),
    );
    await vi.waitFor(() =>
      expect(root.querySelector("p.status")?.textContent).toBe("x"),
    );
    expect(permissions.remove).not.toHaveBeenCalled();
    expect(
      root.querySelector(".settings-connection .origin")?.textContent,
    ).toContain("http://localhost:8000");
  });

  it("Change server asks for the new origin, signs in, then removes the old origin", async () => {
    const { api, sendMessage, permissions } = fakeChrome(
      { ok: true },
      signedIn,
    );
    await bootPanel(mountPoint(), api);
    await openConnectionPage();
    root.querySelector<HTMLElement>("wa-button.change-server")!.click();
    expect(root.querySelector<HTMLInputElement>("wa-input")!.value).toBe(
      "http://localhost:8000",
    );
    submitSignIn(root, "https://kata.example.org");
    await vi.waitFor(() => expect(permissions.remove).toHaveBeenCalledTimes(1));
    expect(permissions.request).toHaveBeenCalledWith({
      origins: ["https://kata.example.org/*"],
    });
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:signIn",
      input: { baseUrl: "https://kata.example.org" },
    });
    expect(permissions.remove).toHaveBeenCalledWith({
      origins: ["http://localhost:8000/*"],
    });
    expect(permissions.request.mock.invocationCallOrder[0]).toBeLessThan(
      permissions.remove.mock.invocationCallOrder[0],
    );
  });

  it("Cancel in change mode returns to the connected view without touching permissions", async () => {
    const { api, permissions } = fakeChrome({ ok: true }, signedIn);
    await bootPanel(mountPoint(), api);
    await openConnectionPage();
    root.querySelector<HTMLElement>("wa-button.change-server")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector("form.signin")).not.toBeNull(),
    );
    const cancel = [
      ...root.querySelectorAll<HTMLElement>("button, wa-button"),
    ].find((b) => b.textContent === "Cancel")!;
    cancel.click();
    await vi.waitFor(() =>
      expect(
        root.querySelector(".settings-connection .origin")?.textContent,
      ).toContain("http://localhost:8000"),
    );
    expect(permissions.request).not.toHaveBeenCalled();
    expect(permissions.remove).not.toHaveBeenCalled();
  });

  it("removing the session origin in the browser falls back to first-run", async () => {
    const permissions = fakePermissions();
    const { api } = fakeChrome({ ok: true }, signedIn, permissions);
    await bootPanel(mountPoint(), api);
    permissions.fire(["https://other.example.org/*"]);
    expect(root.querySelector("form.signin")).toBeNull();
    permissions.fire(["http://localhost:8000/*"]);
    expect(root.querySelector("form.signin")).not.toBeNull();
    expect(root.querySelector("p.origin")).toBeNull();
  });

  const reviewRows = [
    { conceptId: 5, label: "ser", state: null, evidence: "" },
  ];
  const signedIn = { baseUrl: "http://localhost:8000", token: "t" };

  /** Opens Settings, then its Connection page, where Change server and Disconnect now sit. */
  async function openConnectionPage(): Promise<void> {
    openSettings();
    await vi.waitFor(() =>
      expect(root.querySelector("wa-button.open-connection")).not.toBeNull(),
    );
    root.querySelector<HTMLElement>("wa-button.open-connection")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector("section.settings-connection")).not.toBeNull(),
    );
  }

  /** Clicks the tab button of `tab` in the tab bar. */
  const openTab = (tab: string): void => {
    root.querySelector<HTMLElement>(`nav.tabs wa-tab.tab-${tab}`)!.click();
  };

  /** Clicks the Settings button in the panel header. */
  const openSettings = (): void => {
    root
      .querySelector<HTMLElement>(".panel-head wa-button.open-settings")!
      .click();
  };

  describe("tab bar", () => {
    // Lists is a section of the Library tab (design note D10); Settings opens from the header, so the bar has three tabs.
    it.each([
      ["review", "li.review-row"],
      ["tracks", "section.tracks-tab"],
      ["scan", "section.scan-results"],
    ])(
      "a click on the %s tab draws its registry screen (%s)",
      async (tab, selector) => {
        const { api } = fakeChrome({ ok: true, data: reviewRows }, signedIn);
        await bootPanel(mountPoint(), api);
        // Start from another tab, so the click has to leave it.
        openTab(tab === "scan" ? "review" : "scan");
        await vi.waitFor(() =>
          expect(root.querySelector("nav.tabs")).not.toBeNull(),
        );
        openTab(tab);
        await vi.waitFor(() =>
          expect(root.querySelector(selector)).not.toBeNull(),
        );
        expect(
          root
            .querySelector("nav.tabs wa-tab[aria-current]")
            ?.classList.contains(`tab-${tab}`),
        ).toBe(true);
      },
    );

    it("the header Settings button draws the settings home and leaves the tab bar on its tab", async () => {
      const { api } = fakeChrome({ ok: true, data: reviewRows }, signedIn);
      await bootPanel(mountPoint(), api);
      openSettings();
      await vi.waitFor(() =>
        expect(root.querySelector("section.settings-home")).not.toBeNull(),
      );
      expect(root.querySelector("nav.tabs wa-tab[aria-current]")).toBeNull();
    });

    it.each(["Enter", " "])(
      "the %j key on a focused tab draws its screen, as a click does",
      async (key) => {
        const { api } = fakeChrome({ ok: true, data: reviewRows }, signedIn);
        await bootPanel(mountPoint(), api);
        root
          .querySelector<HTMLElement>("nav.tabs wa-tab.tab-review")!
          .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
        await vi.waitFor(() =>
          expect(root.querySelector("li.review-row")).not.toBeNull(),
        );
      },
    );

    it("draws the three tabs of the bar in order, with no Settings tab", async () => {
      const { api } = fakeChrome({ ok: true }, signedIn);
      await bootPanel(mountPoint(), api);
      expect(
        [...root.querySelectorAll("nav.tabs wa-tab")].map((b) =>
          [...b.classList].find((c) => c.startsWith("tab-")),
        ),
      ).toEqual(["tab-today", "tab-scan", "tab-tracks", "tab-review"]);
    });
  });

  describe("token removal", () => {
    it("drops the signed-in panel to the sign-in form when kata.oidc is removed, and ignores a refresh", async () => {
      const listeners: Array<
        (changes: Record<string, { newValue?: unknown }>) => void
      > = [];
      const api: PanelChromeLike = {
        runtime: {
          sendMessage: vi.fn(async (): Promise<PanelReply> => ({ ok: true })),
        },
        storage: {
          local: memoryArea({
            "kata.session": signedIn,
            "kata.oidc": OIDC_TOKENS,
          }),
          onChanged: {
            addListener: (listener) => void listeners.push(listener),
          },
        },
        permissions: fakePermissions(),
      };
      const mounted = mountPoint();
      await bootPanel(mounted, api);
      expect(mounted.querySelector("wa-input")).toBeNull();
      // A refreshed token set is a change with a new value: the panel stays signed in.
      listeners.forEach((listener) =>
        listener({ "kata.oidc": { newValue: OIDC_TOKENS } }),
      );
      expect(mounted.querySelector("wa-input")).toBeNull();
      // A removed set (refresh refused, or cleared by a failed sign-in) has no new value.
      listeners.forEach((listener) => listener({ "kata.oidc": {} }));
      expect(mounted.querySelector("wa-input")).not.toBeNull();
    });

    it("removing kata.oidc also deletes the stored first-run record and pace dismissal of the dropped account", async () => {
      const listeners: Array<
        (changes: Record<string, { newValue?: unknown }>) => void
      > = [];
      const local = memoryArea({
        "kata.session": signedIn,
        "kata.oidc": OIDC_TOKENS,
        firstRun: { steps: {}, skipped: false },
        paceDismissedAt: 123,
      });
      const api: PanelChromeLike = {
        runtime: {
          sendMessage: vi.fn(async (): Promise<PanelReply> => ({ ok: true })),
        },
        storage: {
          local,
          onChanged: {
            addListener: (listener) => void listeners.push(listener),
          },
        },
        permissions: fakePermissions(),
      };
      await bootPanel(mountPoint(), api);
      listeners.forEach((listener) => listener({ "kata.oidc": {} }));
      await vi.waitFor(async () => {
        expect(await local.get("firstRun")).toEqual({});
        expect(await local.get("paceDismissedAt")).toEqual({});
      });
    });

    it("a failed first sign-in that clears kata.oidc keeps the URL the owner typed in the prefill", async () => {
      const listeners: Array<
        (changes: Record<string, { newValue?: unknown }>) => void
      > = [];
      const api: PanelChromeLike = {
        runtime: {
          sendMessage: vi.fn(async (): Promise<PanelReply> => ({
            ok: false,
            error: "core is unreachable",
          })),
        },
        storage: {
          local: memoryArea({}),
          onChanged: {
            addListener: (listener) => void listeners.push(listener),
          },
        },
        permissions: fakePermissions(),
      };
      const mounted = mountPoint();
      await bootPanel(mounted, api);
      submitSignIn(mounted, "https://kata.example.org");
      await vi.waitFor(() =>
        expect(mounted.querySelector("form.signin p.error")?.textContent).toBe(
          failureMessage("network").message,
        ),
      );
      // signIn saved the tokens, then a later step failed and cleared them: the watcher sees the removal.
      listeners.forEach((listener) => listener({ "kata.oidc": {} }));
      expect(mounted.querySelector<HTMLInputElement>("wa-input")!.value).toBe(
        "https://kata.example.org",
      );
    });
  });

  describe("theme", () => {
    afterEach(() => {
      document.documentElement.removeAttribute("data-theme");
    });

    /** Fake chrome with the stored theme (none when undefined); `fire` runs the storage.onChanged listeners. */
    function themeChrome(theme: string | undefined) {
      const items: Record<string, unknown> = {
        "kata.session": signedIn,
        "kata.oidc": OIDC_TOKENS,
      };
      if (theme !== undefined) items["kata.theme"] = theme;
      const area = memoryArea(items);
      const listeners: Array<
        (changes: Record<string, { newValue?: unknown }>) => void
      > = [];
      const api: PanelChromeLike = {
        runtime: {
          sendMessage: vi.fn(async (): Promise<PanelReply> => ({
            ok: true,
            data: null,
          })),
        },
        storage: {
          local: area,
          onChanged: {
            addListener: (listener) => void listeners.push(listener),
          },
        },
        permissions: fakePermissions(),
      };
      const fire = (changes: Record<string, { newValue?: unknown }>) =>
        listeners.forEach((listener) => listener(changes));
      return { api, area, fire };
    }

    it.each(["light", "dark", "system"])(
      "boot sets the data-theme of the page root to the stored %s choice",
      async (theme) => {
        const { api } = themeChrome(theme);
        await bootPanel(mountPoint(), api);
        expect(document.documentElement.getAttribute("data-theme")).toBe(theme);
      },
    );

    it("boot uses system when no theme is stored", async () => {
      const { api } = themeChrome(undefined);
      await bootPanel(mountPoint(), api);
      expect(document.documentElement.getAttribute("data-theme")).toBe(
        "system",
      );
    });

    it("a stored theme change applies to the page root without a reload", async () => {
      const { api, area, fire } = themeChrome("light");
      await bootPanel(mountPoint(), api);
      await area.set({ "kata.theme": "dark" });
      fire({ "kata.theme": { newValue: "dark" } });
      await vi.waitFor(() =>
        expect(document.documentElement.getAttribute("data-theme")).toBe(
          "dark",
        ),
      );
    });
  });

  describe("focus mode", () => {
    const FOCUS_TOGGLE = "div.panel-head wa-button.focus-toggle";

    /** Fake chrome with the stored focus end time (none when undefined); `fire` runs the storage.onChanged listeners. */
    function focusChrome(focusEnds: number | null | undefined) {
      const items: Record<string, unknown> = {
        "kata.session": signedIn,
        "kata.oidc": OIDC_TOKENS,
      };
      if (focusEnds !== undefined) items[SETTINGS_KEYS.focusEndsAt] = focusEnds;
      const area = memoryArea(items);
      const listeners: Array<
        (changes: Record<string, { newValue?: unknown }>) => void
      > = [];
      const api: PanelChromeLike = {
        runtime: {
          sendMessage: vi.fn(async (): Promise<PanelReply> => ({
            ok: true,
            data: null,
          })),
        },
        storage: {
          local: area,
          onChanged: {
            addListener: (listener) => void listeners.push(listener),
          },
        },
        permissions: fakePermissions(),
      };
      const fire = (changes: Record<string, { newValue?: unknown }>) =>
        listeners.forEach((listener) => listener(changes));
      return { api, area, fire };
    }

    it("boot shows the header Focus button on when the stored end time is still in the future", async () => {
      const root = mountPoint();
      const { api } = focusChrome(Date.now() + 3_600_000);
      await bootPanel(root, api);
      await vi.waitFor(() =>
        expect(
          root.querySelector(FOCUS_TOGGLE)?.getAttribute("aria-pressed"),
        ).toBe("true"),
      );
    });

    it("a stored focus change from another context updates the header Focus button without a reload", async () => {
      const root = mountPoint();
      const { api, area, fire } = focusChrome(null);
      await bootPanel(root, api);
      await vi.waitFor(() =>
        expect(
          root.querySelector(FOCUS_TOGGLE)?.getAttribute("aria-pressed"),
        ).toBe("false"),
      );

      await area.set({ [SETTINGS_KEYS.focusEndsAt]: Date.now() + 3_600_000 });
      fire({
        [SETTINGS_KEYS.focusEndsAt]: { newValue: Date.now() + 3_600_000 },
      });
      await vi.waitFor(() =>
        expect(
          root.querySelector(FOCUS_TOGGLE)?.getAttribute("aria-pressed"),
        ).toBe("true"),
      );
    });
  });

  describe("exam mode switch", () => {
    /** Fake chrome whose background keeps exam mode in `background.on`; `fire` runs the storage.onChanged listeners. */
    function examChrome(initiallyOn: boolean) {
      const background = { on: initiallyOn, failState: false, stateReads: 0 };
      const listeners: Array<
        (changes: Record<string, { newValue?: unknown }>) => void
      > = [];
      const sendMessage = vi.fn(
        async (message: PanelMessage): Promise<PanelReply> => {
          if (message.type === "panel:examMode:state") {
            background.stateReads += 1;
            if (background.failState) throw new Error("transport down");
            return {
              ok: true,
              data: background.on ? { sessionId: "7" } : null,
            };
          }
          if (message.type === "panel:examMode:start") background.on = true;
          if (message.type === "panel:examMode:end") background.on = false;
          return { ok: true };
        },
      );
      const api: PanelChromeLike = {
        runtime: { sendMessage },
        storage: {
          local: memoryArea({
            "kata.session": signedIn,
            "kata.oidc": OIDC_TOKENS,
          }),
          onChanged: {
            addListener: (listener) => void listeners.push(listener),
          },
        },
        permissions: fakePermissions(),
      };
      const fire = (changes: Record<string, { newValue?: unknown }>) =>
        listeners.forEach((listener) => listener(changes));
      return { api, sendMessage, background, fire };
    }

    /** The role=switch button of the settings tab, or null before the tab is drawn. */
    const switchButton = (): HTMLElement | null =>
      root.querySelector<HTMLElement>("wa-switch.exam-mode-switch");

    it("shows the exam mode the background reports on boot", async () => {
      const { api } = examChrome(true);
      await bootPanel(mountPoint(), api);
      openTab("scan");
      await vi.waitFor(() =>
        expect(switchButton()?.getAttribute("aria-checked")).toBe("true"),
      );
    });

    it("turning the switch on sends panel:examMode:start and shows the re-read state", async () => {
      const { api, sendMessage } = examChrome(false);
      await bootPanel(mountPoint(), api);
      openTab("scan");
      await vi.waitFor(() => expect(switchButton()).not.toBeNull());
      switchButton()!.click();
      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: "panel:examMode:start",
        }),
      );
      expect(
        sendMessage.mock.calls.some(
          ([message]) => message.type === "panel:examMode:end",
        ),
      ).toBe(false);
      await vi.waitFor(() =>
        expect(switchButton()?.getAttribute("aria-checked")).toBe("true"),
      );
    });

    it("turning the switch off sends panel:examMode:end and opens the exam result screen", async () => {
      const { api, sendMessage } = examChrome(true);
      await bootPanel(mountPoint(), api);
      openTab("scan");
      await vi.waitFor(() =>
        expect(switchButton()?.getAttribute("aria-checked")).toBe("true"),
      );
      switchButton()!.click();
      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: "panel:examMode:end",
        }),
      );
      expect(
        sendMessage.mock.calls.some(
          ([message]) => message.type === "panel:examMode:start",
        ),
      ).toBe(false);
      await vi.waitFor(() =>
        expect(root.querySelector(".em-result")).not.toBeNull(),
      );
    });

    it("turning the switch off from the scan tab still opens the exam result screen", async () => {
      const { api, sendMessage } = examChrome(true);
      await bootPanel(mountPoint(), api);
      openTab("scan");
      await vi.waitFor(() =>
        expect(switchButton()?.getAttribute("aria-checked")).toBe("true"),
      );
      switchButton()!.click();
      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: "panel:examMode:end",
        }),
      );
      await vi.waitFor(() =>
        expect(root.querySelector(".em-result")).not.toBeNull(),
      );
    });

    it("the switch is absent on a settings sub-page, which shows no exam control", async () => {
      const { api } = examChrome(true);
      await bootPanel(mountPoint(), api);
      openSettings();
      await vi.waitFor(() =>
        expect(
          root.querySelector("li.settings-row wa-button.open-appearance"),
        ).not.toBeNull(),
      );
      root
        .querySelector<HTMLElement>(
          "li.settings-row wa-button.open-appearance",
        )!
        .click();
      await vi.waitFor(() =>
        expect(root.querySelector(".settings-home")).toBeNull(),
      );
      expect(switchButton()).toBeNull();
    });

    it("a kata.examMode change re-reads the state and redraws the switch", async () => {
      const { api, background, fire } = examChrome(false);
      await bootPanel(mountPoint(), api);
      openTab("scan");
      await vi.waitFor(() =>
        expect(switchButton()?.getAttribute("aria-checked")).toBe("false"),
      );
      background.on = true;
      fire({ "kata.examMode": { newValue: { sessionId: "7" } } });
      await vi.waitFor(() =>
        expect(switchButton()?.getAttribute("aria-checked")).toBe("true"),
      );
    });

    it("a change under another storage key does not re-read exam mode", async () => {
      const { api, sendMessage, fire } = examChrome(false);
      await bootPanel(mountPoint(), api);
      const reads = () =>
        sendMessage.mock.calls.filter(
          ([message]) => message.type === "panel:examMode:state",
        ).length;
      const before = reads();
      fire({ "kata.other": { newValue: 1 } });
      expect(reads()).toBe(before);
    });

    it("a refused state read at boot counts as off and the panel still draws", async () => {
      const { api, background } = examChrome(true);
      background.failState = true;
      await bootPanel(mountPoint(), api);
      openTab("scan");
      await vi.waitFor(() =>
        expect(switchButton()?.getAttribute("aria-checked")).toBe("false"),
      );
    });

    it("a failed re-read on a storage change keeps the last known exam mode without an unhandled rejection", async () => {
      const { api, background, fire } = examChrome(true);
      await bootPanel(mountPoint(), api);
      openTab("scan");
      await vi.waitFor(() =>
        expect(switchButton()?.getAttribute("aria-checked")).toBe("true"),
      );
      background.failState = true;
      fire({ "kata.examMode": {} });
      await vi.waitFor(() => expect(background.stateReads).toBeGreaterThan(1));
      expect(switchButton()?.getAttribute("aria-checked")).toBe("true");
    });
  });

  describe("Scan page", () => {
    const connected = { baseUrl: "http://localhost:8000", token: "t" };
    /** One finished concept scan: two extracted blocks under one page topic. */
    const scanResult = {
      areaId: 1,
      topicId: 2,
      area: "ser",
      topic: "serial",
      blocks: [
        {
          blockId: "b1",
          concepts: [
            {
              word: "a",
              conceptId: 1,
              label: "A",
              definition: "",
              state: "known",
              candidates: [],
            },
          ],
        },
        {
          blockId: "b2",
          concepts: [
            {
              word: "b",
              conceptId: 2,
              label: "B",
              definition: "",
              state: "new",
              candidates: [],
            },
          ],
        },
      ],
      chunks: [
        { chunkId: 0, state: "done" },
        { chunkId: 1, state: "done" },
      ],
    };

    it("shows the Scan page button when connected and no button on the sign-in form", async () => {
      const { api } = fakeChrome({ ok: true }, connected);
      await bootPanel(mountPoint(), api);
      expect(root.querySelector("button.scan-page")?.textContent).toBe(
        TEXT_SCAN_RESULTS[1],
      );
      root.remove();
      const signedOut = fakeChrome();
      await bootPanel(mountPoint(), signedOut.api);
      expect(root.querySelector("form.signin")).not.toBeNull();
      expect(root.querySelector("button.scan-page")).toBeNull();
    });

    it("sends no panel:scanConcepts at boot", async () => {
      const { api, sendMessage } = fakeChrome({ ok: true }, connected);
      await bootPanel(mountPoint(), api);
      expect(
        sendMessage.mock.calls.some(
          ([message]) => message.type === "panel:scanConcepts",
        ),
      ).toBe(false);
    });

    it("opening the panel reads the stored graph of the active page into the Scan tab, with no scan job", async () => {
      const pageKey = "https://ex.test/p";
      const concept = { id: 7, name: "Pregel", trust: "high" };
      const storedGraph: GraphPageOut = {
        page_key: pageKey,
        concepts: [concept],
        contexts: [],
        mentions: [],
        points: [],
      };
      const graphPage = vi
        .spyOn(CoreClient.prototype, "graphPage")
        .mockResolvedValue(storedGraph);
      const graphTopics = vi
        .spyOn(CoreClient.prototype, "graphTopics")
        .mockResolvedValue([
          { id: 1, name: "Systems", concepts: [concept], children: [] },
        ]);
      const listConceptMarks = vi
        .spyOn(CoreClient.prototype, "listConceptMarks")
        .mockResolvedValue([]);
      const getPageMarks = vi
        .spyOn(CoreClient.prototype, "getPageMarks")
        .mockResolvedValue(null);
      try {
        const { api } = fakeChrome({ ok: true }, connected);
        const sendMessage = vi.fn(async (message: PanelMessage) =>
          message.type === "panel:scanPage"
            ? {
                ok: true,
                data: { pageKey, url: pageKey, title: "Example", text: "Body" },
              }
            : { ok: true },
        );
        api.runtime.sendMessage = sendMessage as typeof api.runtime.sendMessage;
        await bootPanel(mountPoint(), api);
        root.querySelector<HTMLElement>("nav.tabs wa-tab.tab-scan")!.click();
        await vi.waitFor(() =>
          expect(
            root.querySelector("section.scan-results")?.textContent,
          ).toContain("Pregel"),
        );
        expect(graphPage).toHaveBeenCalledWith(pageKey);
      } finally {
        graphPage.mockRestore();
        graphTopics.mockRestore();
        listConceptMarks.mockRestore();
        getPageMarks.mockRestore();
      }
    });

    it("click sends panel:scanConcepts once and ends the strip on done", async () => {
      const { api, sendMessage } = fakeChrome(
        { ok: true, data: scanResult },
        connected,
      );
      await bootPanel(mountPoint(), api);
      root.querySelector<HTMLButtonElement>("button.scan-page")!.click();
      await vi.waitFor(() =>
        expect(
          root.querySelector(".scan-status-slot .scan-strip-state")
            ?.textContent,
        ).toBe(SCAN_STATUS_COPY.state.done),
      );
      expect(sendMessage).toHaveBeenCalledWith({ type: "panel:scanConcepts" });
      expect(
        sendMessage.mock.calls.filter(
          ([message]) => message.type === "panel:scanConcepts",
        ),
      ).toHaveLength(1);
      expect(root.querySelector("p.status")).toBeNull();
    });

    it("a refused scan shows the mapped failure copy in the banner, no raw status line", async () => {
      const { api } = fakeChrome({ ok: false, error: "core down" }, connected);
      await bootPanel(mountPoint(), api);
      root.querySelector<HTMLButtonElement>("button.scan-page")!.click();
      await vi.waitFor(() =>
        expect(
          root.querySelector(".banner.err .scan-error-message")?.textContent,
        ).toBe(failureMessage("unknown").message),
      );
      expect(root.querySelector("p.status")).toBeNull();
      expect(root.querySelector("li.rrow")).toBeNull();
    });

    it("a refused scan with HTTP 401 shows the sign-in copy in the banner", async () => {
      const { api } = fakeChrome(
        { ok: false, error: "expired", status: 401 },
        connected,
      );
      await bootPanel(mountPoint(), api);
      root.querySelector<HTMLButtonElement>("button.scan-page")!.click();
      await vi.waitFor(() =>
        expect(root.querySelector(".banner.err")?.textContent).toBe(
          failureMessage("http_401").message,
        ),
      );
    });

    it("a second click while the scan is in flight sends one message", async () => {
      const { api, sendMessage } = fakeChrome({ ok: true }, connected);
      sendMessage.mockImplementation(
        async (message: PanelMessage): Promise<PanelReply> => {
          if (message.type === "panel:scanConcepts")
            return new Promise<PanelReply>(() => {});
          return { ok: true };
        },
      );
      await bootPanel(mountPoint(), api);
      const scan = root.querySelector<HTMLButtonElement>("button.scan-page")!;
      scan.dispatchEvent(new MouseEvent("click"));
      scan.dispatchEvent(new MouseEvent("click"));
      await vi.waitFor(() =>
        expect(
          root.querySelector(".scan-status-slot .scan-strip-state")
            ?.textContent,
        ).toBe(SCAN_STATUS_COPY.state.scanning),
      );
      expect(
        sendMessage.mock.calls.filter(
          ([message]) => message.type === "panel:scanConcepts",
        ),
      ).toHaveLength(1);
    });

    it("Retry on a failed chunk sends panel:scanRetryChunk with the chunk id", async () => {
      const listeners: Array<(message: unknown) => void> = [];
      const { api, sendMessage } = fakeChrome(
        { ok: true, data: { ...scanResult, blocks: [] } },
        connected,
      );
      api.runtime.onMessage = {
        addListener: (listener) => void listeners.push(listener),
      };
      // The scan reply waits until the progress arrives: progress counts only while the panel's scan runs.
      let finishScan: (reply: PanelReply) => void = () => {};
      const answer = sendMessage.getMockImplementation()!;
      sendMessage.mockImplementation((message: PanelMessage) =>
        message.type === "panel:scanConcepts"
          ? new Promise<PanelReply>((resolve) => {
              finishScan = resolve;
            })
          : answer(message),
      );
      await bootPanel(mountPoint(), api);
      root.querySelector<HTMLButtonElement>("button.scan-page")!.click();
      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: "panel:scanConcepts",
        }),
      );
      // A done chunk beside the failed one makes it a partial failure, which shows the row Retry (scan-retry).
      listeners[0]!({
        type: "scan:progress",
        chunkId: 2,
        state: "done",
        index: 0,
        total: 2,
      });
      listeners[0]!({
        type: "scan:progress",
        chunkId: 3,
        state: "failed",
        index: 1,
        total: 2,
        failedCode: "relay_timeout",
      });
      finishScan({ ok: true, data: { ...scanResult, blocks: [] } });
      const retry = await vi.waitFor(() => {
        const found =
          root.querySelector<HTMLButtonElement>("button.scan-retry");
        expect(found).not.toBeNull();
        return found!;
      });
      sendMessage.mockImplementation(async (): Promise<PanelReply> => ({
        ok: true,
        data: {
          chunkId: 3,
          state: "done",
          target: { topicId: 2, area: "ser", topic: "serial" },
          blocks: [{ blockId: "r1", concepts: [] }],
        },
      }));
      retry.click();
      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: "panel:scanRetryChunk",
          chunkId: 3,
        }),
      );
      // The retried chunk is done in the strip: no failed-chunk row and no Retry button stays.
      // Wait for the retry reply to be applied; a slow reply must not fail the assertion.
      await vi.waitFor(() =>
        expect(root.querySelectorAll("button.scan-retry")).toHaveLength(0),
      );
      await vi.waitFor(() =>
        expect(
          root.querySelector(".scan-strip .scan-strip-state")?.textContent,
        ).toBe(SCAN_STATUS_COPY.state.done),
      );
    });

    it("a reply that lands before the last progress event still ends the strip on the last chunk", async () => {
      const listeners: Array<(message: unknown) => void> = [];
      const { api, sendMessage } = fakeChrome(
        { ok: true, data: scanResult },
        connected,
      );
      api.runtime.onMessage = {
        addListener: (listener) => void listeners.push(listener),
      };
      // The scan reply answers before the last chunk's progress events arrive (separate runtime messages).
      let finishScan: (reply: PanelReply) => void = () => {};
      const answer = sendMessage.getMockImplementation()!;
      sendMessage.mockImplementation((message: PanelMessage) =>
        message.type === "panel:scanConcepts"
          ? new Promise<PanelReply>((resolve) => {
              finishScan = resolve;
            })
          : answer(message),
      );
      await bootPanel(mountPoint(), api);
      root.querySelector<HTMLButtonElement>("button.scan-page")!.click();
      await vi.waitFor(() =>
        expect(sendMessage).toHaveBeenCalledWith({
          type: "panel:scanConcepts",
        }),
      );
      listeners[0]!({
        type: "scan:progress",
        chunkId: 0,
        state: "waiting",
        index: 0,
        total: 2,
      });
      listeners[0]!({
        type: "scan:progress",
        chunkId: 1,
        state: "waiting",
        index: 1,
        total: 2,
      });
      listeners[0]!({
        type: "scan:progress",
        chunkId: 0,
        state: "done",
        index: 0,
        total: 2,
        provider: "stub-provider",
        model: "stub-model",
      });
      finishScan({ ok: true, data: scanResult });
      await vi.waitFor(() =>
        expect(root.querySelector(".scan-stop")).toBeNull(),
      );
      // The last chunk's done event lands after the reply: an ended scan drops it, so the reply's
      // chunk states must have ended the strip on chunk 2 of 2 already.
      listeners[0]!({
        type: "scan:progress",
        chunkId: 1,
        state: "done",
        index: 1,
        total: 2,
      });
      const strip = root.querySelector(".scan-strip");
      expect(strip).not.toBeNull();
      expect(strip!.querySelector(".scan-strip-chunk")?.textContent).toBe(
        "2 of 2 done",
      );
      expect(strip!.querySelector(".scan-strip-state")?.textContent).toBe(
        SCAN_STATUS_COPY.state.done,
      );
      expect(strip!.querySelector(".scan-strip-model")?.textContent).toContain(
        "stub-provider",
      );
    });
  });

  it("the Review tab sends panel:review and draws the returned rows", async () => {
    const { api, sendMessage } = fakeChrome(
      { ok: true, data: reviewRows },
      signedIn,
    );
    await bootPanel(mountPoint(), api);
    openTab("review");
    await vi.waitFor(() =>
      expect(root.querySelector("li.review-row")).not.toBeNull(),
    );
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:review",
      choice: { sort: "name", order: "asc" },
    });
    expect(root.querySelector("span.label")?.textContent).toBe("ser");
    expect(root.querySelector("button.scan-page")).toBeNull();
  });

  it("a refused review shows the load-failed line on the Library tab", async () => {
    const { api } = fakeChrome({ ok: false, error: "core down" }, signedIn);
    await bootPanel(mountPoint(), api);
    openTab("review");
    await vi.waitFor(() =>
      expect(root.querySelector("p.status")?.textContent).toBe(
        REVIEW_TEXT.loadFailed,
      ),
    );
    expect(root.querySelector("li.review-row")).toBeNull();
  });

  it("a state button sends panel:setConcept with the concept id and state", async () => {
    const { api, sendMessage } = fakeChrome(
      { ok: true, data: reviewRows },
      signedIn,
    );
    await bootPanel(mountPoint(), api);
    openTab("review");
    await vi.waitFor(() =>
      expect(root.querySelector("li.review-row")).not.toBeNull(),
    );
    const known = [
      ...root.querySelectorAll<HTMLElement>("wa-button.state-button"),
    ].find((b) => b.getAttribute("aria-label") === "Known")!;
    known.click();
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "panel:setConcept",
        conceptId: 5,
        state: "known",
      }),
    );
  });

  it("the Scan tab leaves the Review tab", async () => {
    const { api } = fakeChrome({ ok: true, data: reviewRows }, signedIn);
    await bootPanel(mountPoint(), api);
    openTab("review");
    await vi.waitFor(() =>
      expect(root.querySelector("li.review-row")).not.toBeNull(),
    );
    openTab("scan");
    expect(root.querySelector("li.review-row")).toBeNull();
    expect(root.querySelector("button.scan-page")).not.toBeNull();
  });

  const courses = [{ id: 4, title: "Algebra", state: "ready" }];
  const courseList = { items: courses, limit: 5, total: 1 };

  it("loads the ready courses at boot and draws one Open course button on the Courses tab", async () => {
    const { api, sendMessage } = fakeChrome(
      { ok: true, data: courseList },
      signedIn,
    );
    await bootPanel(mountPoint(), api);
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:courses" });
    openTab("tracks");
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.courses-tab li button"),
      ).not.toBeNull(),
    );
    expect(root.querySelector("section.courses-tab li span")?.textContent).toBe(
      "Algebra",
    );
    expect(
      root.querySelector("section.courses-tab li button")?.textContent,
    ).toBe(TEXT_COURSES_TAB[5]);
  });

  it("a refused course list shows the could-not-load text on the Courses tab", async () => {
    const { api } = fakeChrome({ ok: false, error: "core down" }, signedIn);
    await bootPanel(mountPoint(), api);
    openTab("tracks");
    await vi.waitFor(() =>
      expect(root.querySelector("section.courses-tab p.error")).not.toBeNull(),
    );
    expect(root.querySelector("section.courses-tab p.error")?.textContent).toBe(
      TEXT_COURSES_TAB[23],
    );
  });

  it("loads the named lists at boot, so the Library Lists section shows them on a warm panel", async () => {
    const lists = [{ id: 1, name: "Networking basics", item_count: 3 }];
    const { api, sendMessage } = courseChrome((message) =>
      message.type === "panel:lists" ? { ok: true, data: lists } : { ok: true },
    );
    await bootPanel(mountPoint(), api);
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:lists" });
    openTab("review");
    await vi.waitFor(() =>
      expect(root.querySelector(".lists-list .list-count")).not.toBeNull(),
    );
    expect(root.querySelector(".lists-list .list-count")?.textContent).toBe(
      "3",
    );
  });

  it("signed out at boot sends no courses request and draws no tab bar", async () => {
    const { api, sendMessage } = fakeChrome({ ok: true, data: courseList });
    await bootPanel(mountPoint(), api);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(root.querySelector("nav.tabs")).toBeNull();
  });

  /** A chrome whose course list follows `listed` and whose other messages answer `other`. */
  function courseChrome(
    other: (message: PanelMessage) => PanelReply,
    listed: () => unknown = () => courseList,
  ) {
    const sendMessage = vi.fn(
      async (message: PanelMessage): Promise<PanelReply> =>
        message.type === "panel:courses"
          ? { ok: true, data: listed() }
          : other(message),
    );
    const api: PanelChromeLike = {
      runtime: { sendMessage },
      storage: {
        local: memoryArea({
          "kata.session": signedIn,
          "kata.oidc": OIDC_TOKENS,
        }),
      },
      permissions: fakePermissions(),
    };
    return { api, sendMessage };
  }

  it("Open course sends panel:courseConcepts with the course id", async () => {
    const { api, sendMessage } = courseChrome(() => ({ ok: true }));
    await bootPanel(mountPoint(), api);
    openTab("tracks");
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.courses-tab li button"),
      ).not.toBeNull(),
    );
    root
      .querySelector<HTMLButtonElement>("section.courses-tab li button")!
      .click();
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "panel:courseConcepts",
        courseId: 4,
      }),
    );
  });

  it("Open course shows the course preview with its version label, and Back returns to the list", async () => {
    const versioned = {
      items: [{ id: 4, title: "Algebra", state: "ready", version: 2 }],
      limit: 5,
      total: 1,
    };
    const { api } = courseChrome(
      () => ({ ok: true }),
      () => versioned,
    );
    await bootPanel(mountPoint(), api);
    openTab("tracks");
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.courses-tab li button"),
      ).not.toBeNull(),
    );
    root
      .querySelector<HTMLButtonElement>("section.courses-tab li button")!
      .click();
    await vi.waitFor(() =>
      expect(root.querySelector("section.course-detail")).not.toBeNull(),
    );
    expect(root.querySelector("section.course-detail h3")?.textContent).toBe(
      "Algebra",
    );
    expect(
      root.querySelector("section.course-detail p.course-version")?.textContent,
    ).toBe(`${COURSE_VERSION_LABEL} 2`);
    expect(root.querySelector("section.courses-tab")).toBeNull();
    const back = [
      ...root.querySelectorAll<HTMLButtonElement>(
        "section.course-detail button",
      ),
    ].find((button) => button.textContent === TEXT_COURSE_DETAIL[6]);
    back!.click();
    expect(root.querySelector("section.course-detail")).toBeNull();
    expect(root.querySelector("section.courses-tab li span")?.textContent).toBe(
      "Algebra",
    );
  });

  it("a refused concepts load shows the preview's could-not-load line, never an empty ready list", async () => {
    const { api } = courseChrome((message) =>
      message.type === "panel:courseConcepts"
        ? { ok: false, error: "core down" }
        : { ok: true },
    );
    await bootPanel(mountPoint(), api);
    openTab("tracks");
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.courses-tab li button"),
      ).not.toBeNull(),
    );
    root
      .querySelector<HTMLButtonElement>("section.courses-tab li button")!
      .click();
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.course-detail p.error")?.textContent,
      ).toBe(TEXT_COURSE_DETAIL[8]),
    );
    expect(root.querySelector("section.course-detail li")).toBeNull();
  });

  it("the Courses tab draws no n of limit line", async () => {
    const { api } = courseChrome(() => ({ ok: true }));
    await bootPanel(mountPoint(), api);
    openTab("tracks");
    expect(root.querySelector("section.courses-tab p.course-limit")).toBeNull();
  });

  it("the course preview draws no Delete button, so no delete request is sent from it", async () => {
    const { api, sendMessage } = courseChrome(() => ({ ok: true }));
    await bootPanel(mountPoint(), api);
    openTab("tracks");
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.courses-tab li button"),
      ).not.toBeNull(),
    );
    root
      .querySelector<HTMLButtonElement>("section.courses-tab li button")!
      .click();
    await vi.waitFor(() =>
      expect(root.querySelector("section.course-detail")).not.toBeNull(),
    );
    expect(
      [...root.querySelectorAll("section.course-detail button")].map(
        (b) => b.textContent,
      ),
    ).not.toContain(TEXT_COURSES_TAB[25]);
    expect(
      sendMessage.mock.calls.some(
        ([message]) => message.type === "panel:deleteCourse",
      ),
    ).toBe(false);
  });

  it("onCreateCourse sends panel:createCourse with the title and reloads the list", async () => {
    let listed: unknown = courseList;
    const { api, sendMessage } = courseChrome(
      (message) => {
        if (message.type === "panel:createCourse") {
          listed = {
            items: [...courseList.items, { id: 6, title: "Rust basics" }],
            limit: 5,
            total: 2,
          };
        }
        return { ok: true };
      },
      () => listed,
    );
    await bootPanel(mountPoint(), api);
    openTab("tracks");
    await captured.handlers!.onCreateCourse("Rust basics");
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:createCourse",
      title: "Rust basics",
    });
    // Boot, the Courses tab open, then the reload after the create.
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => message.type === "panel:courses",
      ),
    ).toHaveLength(3);
    expect(root.querySelectorAll("section.courses-tab li")).toHaveLength(2);
  });

  it("onRegenerateCourse sends panel:regenerateCourse with the course id and reloads the list", async () => {
    const { api, sendMessage } = courseChrome(() => ({ ok: true }));
    await bootPanel(mountPoint(), api);
    await captured.handlers!.onRegenerateCourse(7);
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:regenerateCourse",
      courseId: 7,
    });
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => message.type === "panel:courses",
      ),
    ).toHaveLength(2);
  });

  it("a refused create rejects with the core status and code and does not reload the list", async () => {
    const { api, sendMessage } = courseChrome(() => ({
      ok: false,
      error: "course limit of 3 reached",
      status: 409,
      code: "course_limit",
    }));
    await bootPanel(mountPoint(), api);
    await expect(
      captured.handlers!.onCreateCourse("Rust basics"),
    ).rejects.toMatchObject({
      status: 409,
      code: "course_limit",
    });
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => message.type === "panel:courses",
      ),
    ).toHaveLength(1);
  });
});

describe("bootPanel tracks, exam and ignored handlers", () => {
  const cases: Array<
    [string, (h: PanelHandlers) => Promise<unknown> | undefined, PanelMessage]
  > = [
    [
      "onLoadTracks",
      (h) => h.onLoadTracks!({ limit: 5, beforeId: 9 }),
      { type: "panel:tracks", limit: 5, beforeId: 9 },
    ],
    [
      "onGetTrack",
      (h) => h.onGetTrack!(3),
      { type: "panel:getTrack", trackId: 3 },
    ],
    [
      "onDeleteTrack",
      (h) => h.onDeleteTrack!(3),
      { type: "panel:deleteTrack", trackId: 3 },
    ],
    [
      "onAddQuizSource",
      (h) => h.onAddQuizSource!("https://q.example/x"),
      { type: "panel:addQuizSource", url: "https://q.example/x" },
    ],
    [
      "onImportExamResult",
      (h) => h.onImportExamResult!("{}"),
      { type: "panel:importExamResult", payload: "{}" },
    ],
    [
      "onConfirmExamResult",
      (h) => h.onConfirmExamResult!(4, [1, 2]),
      { type: "panel:confirmExamResult", resultId: 4, conceptIds: [1, 2] },
    ],
    [
      "onDismissExamResult",
      (h) => h.onDismissExamResult!(4),
      { type: "panel:dismissExamResult", resultId: 4 },
    ],
    ["onLoadIgnored", (h) => h.onLoadIgnored!(), { type: "panel:ignored" }],
    [
      "onIgnoreConcept",
      (h) => h.onIgnoreConcept!(8),
      { type: "panel:ignoreConcept", conceptId: 8 },
    ],
    [
      "onUnignoreConcept",
      (h) => h.onUnignoreConcept!(8),
      { type: "panel:unignoreConcept", conceptId: 8 },
    ],
    [
      "onListConceptAliases",
      (h) => h.onListConceptAliases!(3),
      { type: "panel:listConceptAliases", conceptId: 3 },
    ],
    [
      "onAddConceptAlias",
      (h) => h.onAddConceptAlias!(3, "parts"),
      { type: "panel:addConceptAlias", conceptId: 3, alias: "parts" },
    ],
    [
      "onMarkConceptViewed",
      (h) => h.onMarkConceptViewed!(3),
      { type: "panel:markConceptViewed", conceptId: 3 },
    ],
    [
      "onRequestSummary",
      (h) => h.onRequestSummary!("https://p", "page"),
      { type: "panel:requestSummary", url: "https://p", text: "page" },
    ],
    [
      "onCachedSummary",
      (h) => h.onCachedSummary!("https://p", "abc"),
      { type: "panel:cachedSummary", url: "https://p", textSha256: "abc" },
    ],
    ["onNextJoke", (h) => h.onNextJoke!(), { type: "panel:nextJoke" }],
    [
      "onListJokeSources",
      (h) => h.onListJokeSources!(),
      { type: "panel:listJokeSources" },
    ],
  ];

  it.each(cases)(
    "%s sends its panel message and returns the reply data",
    async (_name, call, message) => {
      const { api, sendMessage } = fakeChrome({
        ok: true,
        data: { marker: 1 },
      });
      await bootPanel(document.createElement("div"), api);
      await expect(call(captured.handlers!)).resolves.toEqual({ marker: 1 });
      expect(sendMessage).toHaveBeenCalledWith(message);
    },
  );

  it("the ignored list Restore and Undo send the unignore and ignore panel messages", async () => {
    const { api, sendMessage } = fakeChrome({ ok: true, data: [] });
    await bootPanel(document.createElement("div"), api);
    // Restore sends unignore first (then reloads the list); Undo sends ignore as its first call.
    const beforeRestore = sendMessage.mock.calls.length;
    await captured.handlers!.ignoredList!.onRestore(8);
    expect(sendMessage.mock.calls[beforeRestore]).toEqual([
      { type: "panel:unignoreConcept", conceptId: 8 },
    ]);
    const beforeUndo = sendMessage.mock.calls.length;
    await captured.handlers!.ignoredList!.onUndo(8);
    expect(sendMessage.mock.calls[beforeUndo]).toEqual([
      { type: "panel:ignoreConcept", conceptId: 8 },
    ]);
  });

  it("a refused call rejects with the core status and code", async () => {
    const { api } = fakeChrome({
      ok: false,
      error: "gone",
      status: 404,
      code: "not_found",
    });
    await bootPanel(document.createElement("div"), api);
    await expect(captured.handlers!.onGetTrack!(3)).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });
  });
});

describe("bootPanel Tracks tab and settings home", () => {
  const session = { baseUrl: "http://localhost:8000", token: "t" };
  let root: HTMLElement;

  beforeEach(() => {
    // The signed-in session opens the settings home, whose study profile request must not reach a real core.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
  });

  afterEach(() => {
    root?.remove();
    vi.unstubAllGlobals();
  });

  /** Fake chrome that answers each panel message type from `replies`; other types get a bare ok reply. */
  function chromeWith(
    replies: Record<string, PanelReply>,
    permissions = fakePermissions(),
  ) {
    const sendMessage = vi.fn(
      async (message: PanelMessage) => replies[message.type] ?? { ok: true },
    );
    const api: PanelChromeLike = {
      runtime: { sendMessage },
      storage: {
        local: memoryArea({
          "kata.session": session,
          "kata.oidc": OIDC_TOKENS,
        }),
      },
      permissions,
      // The active tab is a page of site.example; the add-site grant reads its origin.
      tabs: {
        query: vi.fn(async () => [{ url: "https://site.example/lesson" }]),
      },
    };
    return { api, sendMessage, permissions };
  }

  /** Clicks the tab button of `tab` in the tab bar. */
  const openTab = (tab: string): void => {
    root.querySelector<HTMLElement>(`nav.tabs wa-tab.tab-${tab}`)!.click();
  };

  /** Clicks the Settings button in the panel header. */
  const openSettings = (): void => {
    root
      .querySelector<HTMLElement>(".panel-head wa-button.open-settings")!
      .click();
  };

  /** A track as the core sends it (`TrackOut`), with the fields the tab reads. */
  const track = (id: number, name: string, status = "active") => ({
    id,
    name,
    deadline: "2026-12-31",
    priority: 1,
    status,
    items: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  });

  /** Opens the track detail of the first listed track from the Tracks tab, then its Enter exam results button. */
  const openExamFromDetail = async (): Promise<void> => {
    openTab("tracks");
    await vi.waitFor(() =>
      expect(root.querySelector("button.open-track")).not.toBeNull(),
    );
    root.querySelector<HTMLButtonElement>("button.open-track")!.click();
    root
      .querySelector<HTMLButtonElement>(
        "section.track-detail button.open-exam-entry",
      )!
      .click();
  };

  it("the settings home opens the cloud models page through the handlers of the boot", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api } = chromeWith({});
    await bootPanel(root, api);
    openSettings();
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.settings-home wa-button.open-cloudKey"),
      ).not.toBeNull(),
    );
    root
      .querySelector<HTMLElement>(
        "section.settings-home wa-button.open-cloudKey",
      )!
      .click();
    await vi.waitFor(() =>
      expect(root.querySelector("section.cloud-setups")).not.toBeNull(),
    );
  });

  it("the Tracks tab draws the rows of the panel:tracks reply, sorted by name", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api, sendMessage } = chromeWith({
      "panel:tracks": {
        ok: true,
        data: {
          items: [track(1, "Zeta"), track(2, "Alpha")],
          next_before_id: null,
        },
      },
    });
    await bootPanel(root, api);
    openTab("tracks");
    await vi.waitFor(() =>
      expect(root.querySelector("section.tracks-tab")?.textContent).toContain(
        "Alpha",
      ),
    );
    const text = root.querySelector("section.tracks-tab")!.textContent!;
    expect(text.indexOf("Alpha")).toBeLessThan(text.indexOf("Zeta"));
    expect(
      root.querySelector("section.tracks-tab")?.getAttribute("data-state"),
    ).toBe("ready");
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:tracks" });
  });

  it("the Tracks tab shows its could-not-load state when the panel:tracks reply is refused", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api } = chromeWith({
      "panel:tracks": { ok: false, error: "gone" },
    });
    await bootPanel(root, api);
    openTab("tracks");
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.tracks-tab")?.getAttribute("data-state"),
      ).toBe("error"),
    );
  });

  it("the settings home opens the ignored list page, and its Back returns to the home", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api, sendMessage } = chromeWith({
      "panel:ignored": { ok: true, data: [{ concept_id: 8, label: "serial" }] },
    });
    await bootPanel(root, api);
    openSettings();
    await vi.waitFor(() =>
      expect(root.querySelector("section.settings-home")).not.toBeNull(),
    );
    root.querySelector<HTMLElement>("wa-button.open-ignored")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector("section.ignored-list")?.textContent).toContain(
        "serial",
      ),
    );
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:ignored" });
    root
      .querySelector<HTMLButtonElement>("section.ignored-list button.back")!
      .click();
    await vi.waitFor(() =>
      expect(root.querySelector("section.settings-home")).not.toBeNull(),
    );
    expect(root.querySelector("section.ignored-list")).toBeNull();
  });

  it("Add this site asks for the active tab's origin, then sends that origin to the background", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api, sendMessage, permissions } = chromeWith({});
    await bootPanel(root, api);
    openSettings();
    await vi.waitFor(() =>
      expect(root.querySelector("section.settings-home")).not.toBeNull(),
    );
    root.querySelector<HTMLElement>("wa-button.open-sites")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector("section.settings-sites")).not.toBeNull(),
    );
    root.querySelector<HTMLElement>("wa-button.add-site")!.click();
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "panel:addCurrentSite",
        origin: "https://site.example",
      }),
    );
    expect(permissions.request).toHaveBeenCalledWith({
      origins: ["https://site.example/*"],
    });
    const addIndex = sendMessage.mock.calls.findIndex(
      ([message]) => message.type === "panel:addCurrentSite",
    );
    expect(permissions.request.mock.invocationCallOrder[0]).toBeLessThan(
      sendMessage.mock.invocationCallOrder[addIndex],
    );
  });

  it("Add this site shows the refusal and sends nothing when the origin grant is denied", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api, sendMessage, permissions } = chromeWith(
      {},
      fakePermissions(false),
    );
    await bootPanel(root, api);
    openSettings();
    await vi.waitFor(() =>
      expect(root.querySelector("section.settings-home")).not.toBeNull(),
    );
    root.querySelector<HTMLElement>("wa-button.open-sites")!.click();
    await vi.waitFor(() =>
      expect(root.querySelector("section.settings-sites")).not.toBeNull(),
    );
    root.querySelector<HTMLElement>("wa-button.add-site")!.click();
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.settings-sites p.error")?.textContent,
      ).toMatch(/was refused/),
    );
    expect(permissions.request).toHaveBeenCalledTimes(1);
    expect(sendMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "panel:addCurrentSite" }),
    );
  });

  it("the track detail opens the exam entry, saving imports the result and draws the result screen with its score", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const stored = {
      id: 5,
      origin: "page",
      taken_at: "2026-01-01T00:00:00Z",
      passed: true,
      score: 0.85,
      status: "pending",
      concepts: [],
    };
    const { api, sendMessage } = chromeWith({
      "panel:importExamResult": { ok: true, data: stored },
      "panel:tracks": {
        ok: true,
        data: { items: [track(1, "Alpha")], next_before_id: null },
      },
    });
    await bootPanel(root, api);
    await openExamFromDetail();
    const entry = root.querySelector("section.exam-entry")!;
    entry.querySelector<HTMLInputElement>('input[name="date"]')!.value =
      "2026-01-01";
    entry.querySelector<HTMLInputElement>('input[name="score"]')!.value = "85";
    clickHost(entry.querySelector("wa-button.save-result"));
    await vi.waitFor(() =>
      expect(root.querySelector("section.exam-result")).not.toBeNull(),
    );
    expect(root.querySelector("p.exam-score")).toBeNull();
    const sent = sendMessage.mock.calls
      .map((c) => c[0])
      .find((m) => m.type === "panel:importExamResult") as {
      payload: string;
    };
    expect(JSON.parse(sent.payload)).toMatchObject({
      score: 0.85,
      taken_at: "2026-01-01T00:00:00Z",
    });
    clickHost(root.querySelector("wa-button.exam-done"));
    await vi.waitFor(() =>
      expect(root.querySelector("section.settings-home")).not.toBeNull(),
    );
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:confirmExamResult",
      resultId: 5,
      conceptIds: [],
    });
  });

  it("the track detail exam button opens the entry form over an open Settings sub-page", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api } = chromeWith({
      "panel:tracks": {
        ok: true,
        data: { items: [track(1, "Alpha")], next_before_id: null },
      },
    });
    await bootPanel(root, api);
    openSettings();
    await vi.waitFor(() =>
      expect(
        root.querySelector("li.settings-row wa-button.open-appearance"),
      ).not.toBeNull(),
    );
    root
      .querySelector<HTMLElement>("li.settings-row wa-button.open-appearance")!
      .click();
    await vi.waitFor(() =>
      expect(root.querySelector(".settings-home")).toBeNull(),
    );
    await openExamFromDetail();
    await vi.waitFor(() =>
      expect(root.querySelector("section.exam-entry")).not.toBeNull(),
    );
  });

  /** Opens the exam entry from the track detail and fills the date; the caller sets the score and saves. */
  const openFilledEntry = async (replies: Record<string, PanelReply>) => {
    root = document.createElement("main");
    document.body.append(root);
    const chrome = chromeWith({
      "panel:tracks": {
        ok: true,
        data: { items: [track(1, "Alpha")], next_before_id: null },
      },
      ...replies,
    });
    await bootPanel(root, chrome.api);
    await openExamFromDetail();
    const entry = root.querySelector("section.exam-entry")!;
    entry.querySelector<HTMLInputElement>('input[name="date"]')!.value =
      "2026-01-01";
    return { entry, sendMessage: chrome.sendMessage };
  };

  it("a blank or out-of-range score is refused: no import is sent and the form shows its error", async () => {
    for (const score of ["", "   ", "101", "-1", "abc"]) {
      const { entry, sendMessage } = await openFilledEntry({
        "panel:importExamResult": { ok: true, data: {} },
      });
      entry.querySelector<HTMLInputElement>('input[name="score"]')!.value =
        score;
      clickHost(entry.querySelector("wa-button.save-result"));
      await vi.waitFor(() =>
        expect(entry.querySelector("p.error")?.textContent).toBe(
          TEXT_EXAM_RESULT_ENTRY[9],
        ),
      );
      expect(
        sendMessage.mock.calls.some(
          (c) => c[0].type === "panel:importExamResult",
        ),
      ).toBe(false);
      expect(root.querySelector("section.exam-entry")).not.toBeNull();
    }
  });

  it("the score field is a percentage: 1 is sent as 0.01 and 0.5 as 0.005", async () => {
    for (const [typed, sent] of [
      ["1", 0.01],
      ["0.5", 0.005],
    ] as const) {
      const { entry, sendMessage } = await openFilledEntry({
        "panel:importExamResult": {
          ok: true,
          data: { id: 6, score: sent, concepts: [] },
        },
      });
      entry.querySelector<HTMLInputElement>('input[name="score"]')!.value =
        typed;
      clickHost(entry.querySelector("wa-button.save-result"));
      await vi.waitFor(() =>
        expect(root.querySelector("section.exam-result")).not.toBeNull(),
      );
      const imported = sendMessage.mock.calls
        .map((c) => c[0])
        .find((m) => m.type === "panel:importExamResult") as {
        payload: string;
      };
      expect(JSON.parse(imported.payload)).toMatchObject({ score: sent });
    }
  });

  it("a refused Done keeps the result screen with its error line, and Done can be pressed again", async () => {
    const stored = {
      id: 7,
      origin: "page",
      taken_at: "2026-01-01T00:00:00Z",
      passed: true,
      score: 0.9,
      status: "pending",
      concepts: [],
    };
    const { entry, sendMessage } = await openFilledEntry({
      "panel:importExamResult": { ok: true, data: stored },
      "panel:confirmExamResult": { ok: false, error: "gone" },
    });
    entry.querySelector<HTMLInputElement>('input[name="score"]')!.value = "90";
    clickHost(entry.querySelector("wa-button.save-result"));
    await vi.waitFor(() =>
      expect(root.querySelector("section.exam-result")).not.toBeNull(),
    );
    clickHost(root.querySelector("wa-button.exam-done"));
    await vi.waitFor(() =>
      expect(root.querySelector("p.exam-confirm-error")?.textContent).toBe(
        "Could not confirm the result. Press Done to try again.",
      ),
    );
    expect(root.querySelector("section.exam-result")).not.toBeNull();
    expect(root.querySelector("section.settings-home")).toBeNull();
    clickHost(root.querySelector("wa-button.exam-done"));
    await vi.waitFor(() =>
      expect(
        sendMessage.mock.calls.filter(
          (c) => c[0].type === "panel:confirmExamResult",
        ),
      ).toHaveLength(2),
    );
  });

  it("Open course items draws the course page of the listed course and removes the result screen", async () => {
    const stored = {
      id: 9,
      origin: "page",
      taken_at: "2026-01-01T00:00:00Z",
      passed: false,
      score: 0.4,
      status: "pending",
      concepts: [{ concept_id: 3, correct: false, confirmed: false }],
    };
    const { entry } = await openFilledEntry({
      "panel:importExamResult": { ok: true, data: stored },
      "panel:courses": {
        ok: true,
        data: {
          items: [
            { id: 4, title: "Algebra", state: "ready", concept_ids: [3] },
          ],
          limit: 5,
          total: 1,
        },
      },
      "panel:openCourse": { ok: true },
    });
    entry.querySelector<HTMLInputElement>('input[name="score"]')!.value = "40";
    clickHost(entry.querySelector("wa-button.save-result"));
    await vi.waitFor(() =>
      expect(root.querySelector("wa-button.exam-open-items")).not.toBeNull(),
    );
    clickHost(root.querySelector("wa-button.exam-open-items"));
    await vi.waitFor(() =>
      expect(root.querySelector("section.course-page")).not.toBeNull(),
    );
    expect(root.querySelector("section.exam-result")).toBeNull();
  });

  it("a refused panel:openCourse keeps the result screen and shows its message", async () => {
    const stored = {
      id: 10,
      origin: "page",
      taken_at: "2026-01-01T00:00:00Z",
      passed: false,
      score: 0.4,
      status: "pending",
      concepts: [{ concept_id: 3, correct: false, confirmed: false }],
    };
    const { entry } = await openFilledEntry({
      "panel:importExamResult": { ok: true, data: stored },
      "panel:courses": {
        ok: true,
        data: {
          items: [
            { id: 4, title: "Algebra", state: "ready", concept_ids: [3] },
          ],
          limit: 5,
          total: 1,
        },
      },
      "panel:openCourse": { ok: false, error: "open refused" },
    });
    entry.querySelector<HTMLInputElement>('input[name="score"]')!.value = "40";
    clickHost(entry.querySelector("wa-button.save-result"));
    await vi.waitFor(() =>
      expect(root.querySelector("wa-button.exam-open-items")).not.toBeNull(),
    );
    clickHost(root.querySelector("wa-button.exam-open-items"));
    await vi.waitFor(() =>
      expect(root.querySelector("p.exam-open-error")?.textContent).toBe(
        failureMessage("unknown").message,
      ),
    );
    expect(root.querySelector("section.exam-result")).not.toBeNull();
    expect(root.querySelector("section.course-page")).toBeNull();
  });

  it("the result screen with a wrong concept draws no Open course items button when no listed course covers the concept", async () => {
    const stored = {
      id: 8,
      origin: "page",
      taken_at: "2026-01-01T00:00:00Z",
      passed: false,
      score: 0.4,
      status: "pending",
      concepts: [{ concept_id: 3, correct: false, confirmed: false }],
    };
    const { entry } = await openFilledEntry({
      "panel:importExamResult": { ok: true, data: stored },
    });
    entry.querySelector<HTMLInputElement>('input[name="score"]')!.value = "40";
    clickHost(entry.querySelector("wa-button.save-result"));
    await vi.waitFor(() =>
      expect(root.querySelector("section.exam-result")).not.toBeNull(),
    );
    expect(root.querySelector(".exam-row-needs")).not.toBeNull();
    expect(root.querySelector("wa-button.exam-open-items")).toBeNull();
  });

  it("a refused panel:ignored keeps the settings home drawn", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api } = chromeWith({
      "panel:ignored": { ok: false, error: "gone" },
    });
    await bootPanel(root, api);
    openSettings();
    await vi.waitFor(() =>
      expect(root.querySelector("section.settings-home")).not.toBeNull(),
    );
    root.querySelector<HTMLElement>("wa-button.open-ignored")!.click();
    // Let the refused reply settle; the page must not open and nothing may reject unhandled.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(root.querySelector("section.ignored-list")).toBeNull();
    expect(root.querySelector("section.settings-home")).not.toBeNull();
  });

  it("the Tracks tab Open and New buttons call the boot track handlers", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api } = chromeWith({
      "panel:tracks": {
        ok: true,
        data: { items: [track(1, "Alpha")], next_before_id: null },
      },
    });
    await bootPanel(root, api);
    const onOpenTrack = vi.spyOn(captured.handlers!, "onOpenTrack");
    const onNewTrack = vi.spyOn(captured.handlers!, "onNewTrack");
    openTab("tracks");
    await vi.waitFor(() =>
      expect(root.querySelector("button.open-track")).not.toBeNull(),
    );
    root.querySelector<HTMLButtonElement>("button.open-track")!.click();
    expect(onOpenTrack).toHaveBeenCalledWith(1);
    root
      .querySelector<HTMLButtonElement>("section.track-detail button.back")!
      .click();
    await vi.waitFor(() =>
      expect(root.querySelector("button.new-track")).not.toBeNull(),
    );
    root.querySelector<HTMLButtonElement>("button.new-track")!.click();
    expect(onNewTrack).toHaveBeenCalledTimes(1);
  });

  it("a track row click draws the track detail, and New track draws the create form", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api } = chromeWith({
      "panel:tracks": {
        ok: true,
        data: { items: [track(1, "Alpha")], next_before_id: null },
      },
    });
    await bootPanel(root, api);
    openTab("tracks");
    await vi.waitFor(() =>
      expect(root.querySelector("button.open-track")).not.toBeNull(),
    );
    root.querySelector<HTMLButtonElement>("button.open-track")!.click();
    expect(root.querySelector("section.track-detail")).not.toBeNull();
    expect(root.querySelector("section.tracks-tab")).toBeNull();
    root
      .querySelector<HTMLButtonElement>("section.track-detail button.back")!
      .click();
    await vi.waitFor(() =>
      expect(root.querySelector("button.new-track")).not.toBeNull(),
    );
    root.querySelector<HTMLButtonElement>("button.new-track")!.click();
    expect(root.querySelector("form.track-create")).not.toBeNull();
  });

  /** Fills the create form and submits it, as the owner does with Create. */
  const submitTrackCreate = (name: string, deadline: string): void => {
    const form = root.querySelector("form.track-create") as HTMLFormElement;
    (form.querySelector('input[name="name"]') as HTMLInputElement).value = name;
    (form.querySelector('input[name="deadline"]') as HTMLInputElement).value =
      deadline;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
  };

  it("Save on the create form sends the track, then the Tracks tab shows the new row", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api, sendMessage } = chromeWith({});
    let created = false;
    sendMessage.mockImplementation(async (message: PanelMessage) => {
      if (message.type === "panel:createTrack") {
        created = true;
        return { ok: true, data: track(2, "Beta") };
      }
      if (message.type === "panel:tracks") {
        const items = created
          ? [track(1, "Alpha"), track(2, "Beta")]
          : [track(1, "Alpha")];
        return { ok: true, data: { items, next_before_id: null } };
      }
      return { ok: true };
    });
    await bootPanel(root, api);
    openTab("tracks");
    // Wait for the list load to finish first: its redraw would replace the form the test submits.
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.tracks-tab")?.getAttribute("data-state"),
      ).toBe("ready"),
    );
    root.querySelector<HTMLButtonElement>("button.new-track")!.click();
    submitTrackCreate("Beta", "2027-03-01");
    await vi.waitFor(() =>
      expect(root.querySelector("section.tracks-tab")?.textContent).toContain(
        "Beta",
      ),
    );
    expect(root.querySelector("form.track-create")).toBeNull();
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:createTrack",
      input: { name: "Beta", deadline: "2027-03-01" },
    });
  });

  it("a refused Save keeps the create form open with its error line and does not reload the list", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api, sendMessage } = chromeWith({
      "panel:tracks": {
        ok: true,
        data: { items: [track(1, "Alpha")], next_before_id: null },
      },
      "panel:createTrack": { ok: false, error: "refused" },
    });
    await bootPanel(root, api);
    openTab("tracks");
    // Wait for the list load to finish first: its redraw would replace the form the test submits.
    await vi.waitFor(() =>
      expect(
        root.querySelector("section.tracks-tab")?.getAttribute("data-state"),
      ).toBe("ready"),
    );
    root.querySelector<HTMLButtonElement>("button.new-track")!.click();
    submitTrackCreate("Beta", "2027-03-01");
    await vi.waitFor(() =>
      expect(root.querySelector("form.track-create p.error")?.textContent).toBe(
        failureMessage("unknown").message,
      ),
    );
    expect(
      root.querySelector("form.track-create button[type=submit]"),
    ).not.toBeNull();
    expect(
      (
        root.querySelector(
          "form.track-create button[type=submit]",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    const listLoads = sendMessage.mock.calls.filter(
      ([message]) => message.type === "panel:tracks",
    );
    expect(listLoads).toHaveLength(1);
  });

  it("the track detail Add source and Quiz buttons open their screens, and back returns to the detail", async () => {
    root = document.createElement("main");
    document.body.append(root);
    const { api } = chromeWith({
      "panel:tracks": {
        ok: true,
        data: { items: [track(1, "Alpha")], next_before_id: null },
      },
    });
    await bootPanel(root, api);
    openTab("tracks");
    await vi.waitFor(() =>
      expect(root.querySelector("button.open-track")).not.toBeNull(),
    );
    root.querySelector<HTMLButtonElement>("button.open-track")!.click();
    expect(
      root.querySelector("section.track-detail")?.getAttribute("data-state"),
    ).toBe("ready");
    expect(root.querySelector("section.track-detail")!.textContent).toContain(
      "Alpha",
    );
    root
      .querySelector<HTMLButtonElement>(
        "section.track-detail button.add-source",
      )!
      .click();
    expect(root.querySelector("section.source-add")).not.toBeNull();
    expect(root.querySelector("section.track-detail")).toBeNull();
    clickHost(root.querySelector("section.source-add wa-button.cancel"));
    expect(root.querySelector("section.track-detail")).not.toBeNull();
    expect(root.querySelector("section.source-add")).toBeNull();
    root
      .querySelector<HTMLButtonElement>("section.track-detail button.quiz")!
      .click();
    expect(root.querySelector("section.quiz-run")).not.toBeNull();
    expect(root.querySelector("section.track-detail")).toBeNull();
    clickHost(root.querySelector("section.quiz-run wa-button.stop"));
    expect(root.querySelector("section.track-detail")).not.toBeNull();
    expect(root.querySelector("section.quiz-run")).toBeNull();
  });
});

describe("header month use in the boot", () => {
  const signedInStore = { baseUrl: "http://localhost:8000", token: "t" };
  let root: HTMLElement | null = null;

  afterEach(() => {
    root?.remove();
    root = null;
  });

  function mountPoint(): HTMLElement {
    root = document.createElement("main");
    root.id = "panel";
    document.body.append(root);
    return root;
  }

  /** A signed-in panel whose background answers the month rows and the exam mode state. */
  function monthChrome(examOn: boolean) {
    const { api } = fakeChrome({ ok: true }, signedInStore);
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> => {
      if (message.type === "panel:examMode:state") return { ok: true, data: examOn ? { sessionId: "s" } : null };
      return { ok: true, data: [] };
    });
    api.runtime.sendMessage = sendMessage;
    const listeners: Array<(changes: Record<string, unknown>) => void> = [];
    api.storage.onChanged = { addListener: (listener) => listeners.push(listener) };
    return { api, sendMessage, listeners };
  }

  it("reloads when the limit changes", async () => {
    const { api, sendMessage, listeners } = monthChrome(false);
    await bootPanel(mountPoint(), api);
    const monthReads = () => sendMessage.mock.calls.filter(([m]) => m.type === "panel:monthUsage").length;
    const before = monthReads();
    for (const listener of listeners) listener({ [MONTH_LIMIT_KEY]: 10 });
    await vi.waitFor(() => expect(monthReads()).toBe(before + 1));
  });

  it("exam mode asks nothing", async () => {
    const { api, sendMessage } = monthChrome(true);
    await bootPanel(mountPoint(), api);
    expect(sendMessage.mock.calls.some(([m]) => m.type === "panel:monthUsage")).toBe(false);
  });
});
