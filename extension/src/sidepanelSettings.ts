/**
 * Handlers of the Settings pages that read the settings store: auto-scan sites, jokes, appearance, and the
 * connection page's sign-out confirm. Each page's values are read into the panel state when the page opens
 * and re-read after a write; the handlers redraw through deps.draw.
 */

import type { PanelState } from "./sidepanel";
import { SettingsStore } from "./settingsStore";
import type { StorageArea } from "./tokenStore";
import type { SettingsPageHandlers } from "./types";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { ThemeChoice } from "./ui/panel/settingsPages";

/** Dependencies of the settings page handlers: storage, the panel state, redraw and the sign-out. */
export interface SettingsPagesDeps {
  area: StorageArea;
  state: PanelState;
  draw: () => void;
  /** Ends the session; the panel keeps its session when the sign-out is refused. */
  disconnect: () => void | Promise<void>;
}

/** Pages that read the settings store; the other pages keep their own handlers. */
const STORE_PAGES: readonly SettingsPage[] = ["connection", "sites", "jokes", "appearance"];

/** Builds the settings page handlers over the settings store and the panel state. */
export function settingsPageHandlers(deps: SettingsPagesDeps): SettingsPageHandlers {
  const { area, state, draw, disconnect } = deps;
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
      state.settingsPage = page;
      draw();
    },

    async onRemoveSite(site: string): Promise<void> {
      await store.removeAutoScanSite(site);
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
