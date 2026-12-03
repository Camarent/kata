import { button, el } from "../dom";
import { TEXT_SETTINGS_HOME } from "../strings";

const [TITLE, CONNECTION, SITES, JOKES, APPEARANCE, ALLOWLIST, IGNORED] = TEXT_SETTINGS_HOME;

/** Settings pages reachable from the settings home. */
export type SettingsPage = "connection" | "sites" | "jokes" | "appearance" | "allowlist" | "ignored";

/** Opens one settings page; the caller swaps the screen. */
export interface SettingsHomeHandlers {
  onOpen: (page: SettingsPage) => void;
}

/**
 * Pages the settings tab mounts. The home shows one row per entry, so a row exists only for a mounted page.
 * renderSettingsView in sidepanel.ts must draw a screen for each entry; the sidepanel test clicks every row.
 */
export const MOUNTED_SETTINGS_PAGES: readonly SettingsPage[] = ["ignored"];

/** Row label of every settings page; typed over all pages so a new page needs a label. */
const PAGE_LABELS: Record<SettingsPage, string> = {
  connection: CONNECTION,
  sites: SITES,
  jokes: JOKES,
  appearance: APPEARANCE,
  allowlist: ALLOWLIST,
  ignored: IGNORED,
};

/** Settings home: one row per mounted page, in the order of MOUNTED_SETTINGS_PAGES. */
export function renderSettingsHome(handlers: SettingsHomeHandlers): HTMLElement {
  const screen = el("section", undefined, "settings-home");
  screen.append(el("h2", TITLE));
  const list = el("ul");
  for (const page of MOUNTED_SETTINGS_PAGES) {
    const item = el("li", undefined, "settings-row");
    item.append(button(PAGE_LABELS[page], () => handlers.onOpen(page), `open-${page}`));
    list.append(item);
  }
  screen.append(list);
  return screen;
}
