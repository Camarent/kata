/**
 * Handlers of the Settings pages that read the settings store: auto-scan sites, jokes, appearance, and the
 * connection page's sign-out confirm. Each page's values are read into the panel state when the page opens
 * and re-read after a write; the handlers redraw through deps.draw.
 */

import type { ChromeLike } from "./messages";
import type { PanelState } from "./sidepanelState";
import { SettingsStore } from "./settingsStore";
import { loadModelPrices, loadMonthLimit, removeModelPrice, saveModelPrice, saveMonthLimit } from "./prices";
import { userTab, type UserTabApi } from "./panelFallback";
import { readPage } from "./pageRead";
import type { StorageArea } from "./tokenStore";
import type { SettingsPageHandlers } from "./types";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { ThemeChoice } from "./ui/panel/settingsPages";
import { refusalText } from "./ui/failureMessages";
import { webOriginOf } from "./webOrigin";

/**
 * The part of `chrome` the add-site grant uses: the page the user means (userTab), the page read (sendMessage)
 * for a tab whose address Chrome hides, and the origin permission request.
 */
export interface SiteGrantApi extends UserTabApi {
  tabs: UserTabApi["tabs"] & { sendMessage?: ChromeLike["tabs"]["sendMessage"] };
  permissions: { request(request: { origins: string[] }): Promise<boolean> };
}

/**
 * Asks the browser for permission to read the active tab's web origin and returns that origin, so the
 * background adds the same origin that was granted. The origin is the tab address when Chrome shows it, else
 * the address the page reports through readPage. Rejects with the refusal text when the page has no web
 * address (browser page, PDF, no content script) or the grant is denied; such a refusal asks for no permission.
 * Call only from the add-site click: the request needs its user gesture, so it follows the one page read.
 */
export async function requestActiveSite(api: SiteGrantApi): Promise<string> {
  const origin = await activeSiteOrigin(api);
  // Chrome match patterns carry no port: the host pattern covers every port of this host.
  const { protocol, hostname } = new URL(origin);
  const granted = await api.permissions.request({ origins: [`${protocol}//${hostname}/*`] });
  if (!granted) throw new Error("Permission to read this site was refused; it was not added.");
  return origin;
}

/** The web origin of the active tab, read from the tab address or, when hidden, from the page read. Rejects with the refusal text. */
async function activeSiteOrigin(api: SiteGrantApi): Promise<string> {
  const tab = await userTab(api);
  if (tab?.url !== undefined) {
    const origin = webOriginOf(tab.url);
    if (origin !== null) return origin;
  }
  const { sendMessage } = api.tabs;
  if (tab?.id === undefined || sendMessage === undefined) throw new Error(refusalText("browser_page"));
  const read = await readPage({ tabs: { sendMessage } }, tab.id);
  if (read.kind === "ok") {
    const origin = webOriginOf(read.page.url);
    if (origin === null) throw new Error(refusalText("browser_page"));
    return origin;
  }
  // A near-empty or error page still has an address and can be added; other refusals end the add.
  const origin = read.url === undefined ? null : webOriginOf(read.url);
  if (origin !== null && (read.refusal === "near_empty" || read.refusal === "error_page")) return origin;
  throw new Error(refusalText(read.refusal));
}

/** Dependencies of the settings page handlers: storage, the panel state, redraw and the sign-out. */
interface SettingsPagesDeps {
  area: StorageArea;
  state: PanelState;
  draw: () => void;
  /** Ends the session; the panel keeps its session when the sign-out is refused. */
  disconnect: () => void | Promise<void>;
  /** Opens the server change form (the panel's onChangeServer); the Settings connection page offers it. */
  changeServer: () => void;
  /** Asks the browser for the active tab's site (a user gesture) and returns its origin; rejects with the refusal reason when denied. */
  requestCurrentSite: () => Promise<string>;
  /** Asks the background to add the granted origin to the auto-scan list; rejects with the refusal reason. */
  addCurrentSite: (origin: string) => Promise<void>;
}

/** Pages that read the settings store; the other pages keep their own handlers. */
const STORE_PAGES: readonly SettingsPage[] = ["connection", "sites", "jokes", "appearance", "usage"];

/** Builds the settings page handlers over the settings store and the panel state. */
export function settingsPageHandlers(deps: SettingsPagesDeps): SettingsPageHandlers {
  const { area, state, draw, disconnect, changeServer, requestCurrentSite, addCurrentSite } = deps;
  const store = new SettingsStore(area);

  /** Reads every value the settings pages show into the panel state. */
  const loadSettings = async (): Promise<void> => {
    state.settings = {
      sites: [...(await store.autoScanSites())],
      jokesEnabled: await store.jokesEnabled(),
      jokeIntervalHours: await store.jokeIntervalHours(),
      theme: await store.theme(),
      usage: {
        limitUsd: await loadMonthLimit(area),
        prices: await loadModelPrices(area),
        rescanAutoParts: await store.rescanAutoParts(),
      },
    };
  };

  /**
   * Runs one use-group write, re-reads the settings and hands the new limit and prices to the header's
   * month use, so the top bar shows the change without a reload.
   */
  const writeUsage = async (write: () => Promise<void>): Promise<void> => {
    await write();
    await loadSettings();
    if (state.monthUse != null && state.settings?.usage !== undefined) {
      state.monthUse = {
        ...state.monthUse,
        limitUsd: state.settings.usage.limitUsd,
        prices: state.settings.usage.prices,
      };
    }
    draw();
  };

  return {
    usage: {
      onSaveLimit: (limitUsd) => writeUsage(() => saveMonthLimit(area, limitUsd)),
      onSavePrice: (model, price) => writeUsage(() => saveModelPrice(area, model, price)),
      onRemovePrice: (model) => writeUsage(() => removeModelPrice(area, model)),
      onSaveParts: (parts) => writeUsage(() => store.setRescanAutoParts(parts)),
    },

    async open(page: SettingsPage): Promise<void> {
      if (!STORE_PAGES.includes(page)) return;
      await loadSettings();
      state.signOutConfirm = null;
      state.sitesError = null;
      state.settingsPage = page;
      draw();
    },

    async onRemoveSite(site: string): Promise<void> {
      await store.removeAutoScanSite(site);
      await loadSettings();
      draw();
    },

    async onAddSite(): Promise<void> {
      try {
        // The grant comes first: a denied request leaves the list unchanged.
        const origin = await requestCurrentSite();
        await addCurrentSite(origin);
        state.sitesError = null;
      } catch (error) {
        // The refusal reason (e.g. a browser page with no web origin) is shown on the sites page.
        state.sitesError = error instanceof Error ? error.message : "Could not add this site.";
      }
      await loadSettings();
      draw();
    },

    async onToggleJokes(enabled: boolean): Promise<void> {
      await store.setJokesEnabled(enabled);
      await loadSettings();
      draw();
    },

    async onJokeInterval(hours: number): Promise<void> {
      await store.setJokeIntervalHours(hours);
      await loadSettings();
      draw();
    },

    async onTheme(theme: ThemeChoice): Promise<void> {
      await store.setTheme(theme);
      await loadSettings();
      draw();
    },

    onSignOutOpen(): void {
      state.signOutConfirm = { failed: false };
      draw();
    },

    onSignOutCancel(): void {
      state.signOutConfirm = null;
      draw();
    },

    onChangeServer(): void {
      changeServer();
    },

    onDisconnect(): void | Promise<void> {
      return disconnect();
    },

    async onSignOutConfirm(): Promise<void> {
      try {
        await disconnect();
      } catch {
        // A rejected sign-out is shown as failed below, the same as a refused one.
      }
      // A successful sign-out clears the session; any session left means the sign-out was refused.
      state.signOutConfirm = state.session === null ? null : { failed: true };
      draw();
    },

    onBack(): void {
      state.settingsPage = null;
      state.signOutConfirm = null;
      draw();
    },
  };
}
