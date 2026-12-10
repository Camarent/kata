/**
 * Handlers of the Settings pages that read the settings store: auto-scan sites, jokes, appearance, and the
 * connection page's sign-out confirm. Each page's values are read into the panel state when the page opens
 * and re-read after a write; the handlers redraw through deps.draw.
 */

import type { PanelState } from "./sidepanelState";
import { SettingsStore } from "./settingsStore";
import type { StorageArea } from "./tokenStore";
import type { SettingsPageHandlers } from "./types";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { ThemeChoice } from "./ui/panel/settingsPages";
import { webOriginOf } from "./webOrigin";

/** The part of `chrome` the add-site grant uses: the active tab's URL and the origin permission request. */
export interface SiteGrantApi {
  permissions: { request(request: { origins: string[] }): Promise<boolean> };
  tabs: { query(query: { active: boolean; currentWindow: boolean }): Promise<{ url?: string }[]> };
}

/**
 * Asks the browser for permission to read the active tab's web origin and returns that origin, so the
 * background adds the same origin that was granted. Rejects with the refusal reason when the page has no
 * web origin or the grant is denied. Call only from the add-site click: the request needs its user gesture.
 */
export async function requestActiveSite(api: SiteGrantApi): Promise<string> {
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  const origin = tab?.url === undefined ? null : webOriginOf(tab.url);
  if (origin === null) throw new Error("page has no usable URL");
  // Chrome match patterns carry no port: the host pattern covers every port of this host.
  const { protocol, hostname } = new URL(origin);
  const granted = await api.permissions.request({ origins: [`${protocol}//${hostname}/*`] });
  if (!granted) throw new Error("Permission to read this site was refused; it was not added.");
  return origin;
}

/** Dependencies of the settings page handlers: storage, the panel state, redraw and the sign-out. */
export interface SettingsPagesDeps {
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
const STORE_PAGES: readonly SettingsPage[] = ["connection", "sites", "jokes", "appearance"];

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
    };
  };

  return {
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
