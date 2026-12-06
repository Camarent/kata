import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import { TEXT_SETTINGS_HOME } from "../strings";

const [TITLE, CONNECTION, SITES, JOKES, APPEARANCE, ALLOWLIST, IGNORED, CLOUD_KEY] = TEXT_SETTINGS_HOME;

/** Settings pages reachable from the settings home. */
export type SettingsPage = "connection" | "sites" | "jokes" | "appearance" | "allowlist" | "ignored" | "cloudKey";

/** Opens one settings page; the caller swaps the screen. */
interface SettingsHomeHandlers {
  onOpen: (page: SettingsPage) => void;
}

/**
 * Pages the settings tab mounts. The home shows one row per entry, so a row exists only for a mounted page.
 * renderSettingsView in sidepanelSettingsView.ts must draw a screen for each entry; the sidepanel test clicks every row.
 */
export const MOUNTED_SETTINGS_PAGES: readonly SettingsPage[] = [
  "connection",
  "sites",
  "jokes",
  "appearance",
  "ignored",
  "cloudKey",
];

/** Row label of every settings page; typed over all pages so a new page needs a label. */
const PAGE_LABELS: Record<SettingsPage, string> = {
  connection: CONNECTION,
  sites: SITES,
  jokes: JOKES,
  appearance: APPEARANCE,
  allowlist: ALLOWLIST,
  ignored: IGNORED,
  cloudKey: CLOUD_KEY,
};

/** Settings home body: the title and one wa-button row per mounted page. */
function SettingsHomeView({ onOpen }: SettingsHomeHandlers): JSX.Element {
  return (
    <section class="settings-home">
      <h2>{TITLE}</h2>
      <ul>
        {MOUNTED_SETTINGS_PAGES.map((page) => (
          <li key={page} class="settings-row">
            <wa-button type="button" class={`btn open-${page}`} onClick={() => onOpen(page)}>
              {PAGE_LABELS[page]}
            </wa-button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Settings home: one row per mounted page, in the order of MOUNTED_SETTINGS_PAGES. */
export function renderSettingsHome(handlers: SettingsHomeHandlers): HTMLElement {
  return mountPreact(SettingsHomeView, { onOpen: handlers.onOpen });
}
