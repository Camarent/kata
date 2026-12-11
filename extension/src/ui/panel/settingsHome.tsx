import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import { TEXT_SETTINGS_HOME } from "../strings";

const [TITLE, CONNECTION, SITES, JOKES, APPEARANCE, ALLOWLIST, IGNORED, CLOUD_KEY] = TEXT_SETTINGS_HOME;

/**
 * Settings section headings with their short lines, in display order (pages per section: SETTINGS_SECTIONS).
 * Models is drawn by renderLocalModel; About shows `${About line} ${version}` on the settings home.
 */
export const TEXT_SETTINGS_SECTIONS = [
  ["Account and server", "Sign-in, the Kata server and the cloud key."],
  ["Scanning", "Which sites scan on their own and which words stay out."],
  ["Appearance", "The theme, and the jokes from the pin."],
  ["Models", "Start the local model, measure it and pick its engine."],
  ["About", "Version"],
] as const;

/** Settings pages reachable from the settings home. */
export type SettingsPage = "connection" | "sites" | "jokes" | "appearance" | "allowlist" | "ignored" | "cloudKey";

/** Opens one settings page; the caller swaps the screen. */
interface SettingsHomeHandlers {
  onOpen: (page: SettingsPage) => void;
}

/** A named group on the settings home: heading, short line, and the pages under it in row order. */
interface SettingsSection {
  heading: string;
  line: string;
  pages: readonly SettingsPage[];
}

const [ACCOUNT, SCANNING, LOOK, , ABOUT] = TEXT_SETTINGS_SECTIONS;

/** Settings home sections in display order. No exam control belongs here. */
const SETTINGS_SECTIONS = [
  { heading: ACCOUNT[0], line: ACCOUNT[1], pages: ["connection", "cloudKey"] },
  { heading: SCANNING[0], line: SCANNING[1], pages: ["sites", "ignored"] },
  { heading: LOOK[0], line: LOOK[1], pages: ["appearance", "jokes"] },
] as const satisfies readonly SettingsSection[];

/**
 * Pages the settings tab mounts. The home shows one row per entry, so a row exists only for a mounted page.
 * renderSettingsView in sidepanelSettingsView.ts must draw a screen for each entry; the sidepanel test clicks every row.
 */
export const MOUNTED_SETTINGS_PAGES: readonly SettingsPage[] = SETTINGS_SECTIONS.flatMap((section) => section.pages);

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

/** Extension version from the manifest; empty where the extension runtime is absent (unit tests). */
function extensionVersion(): string {
  return globalThis.chrome?.runtime?.getManifest?.().version ?? "";
}

/** Settings home body: the title, one section per group with its heading, line and a wa-button row per page, then About. */
function SettingsHomeView({ onOpen }: SettingsHomeHandlers): JSX.Element {
  return (
    <section class="settings-home">
      <h2>{TITLE}</h2>
      {SETTINGS_SECTIONS.map((section) => (
        <section class="settings-section" key={section.heading}>
          <h3>{section.heading}</h3>
          <p class="settings-section-line">{section.line}</p>
          <ul>
            {section.pages.map((page) => (
              <li key={page} class="settings-row">
                <wa-button type="button" appearance="plain" class={`btn open-${page}`} onClick={() => onOpen(page)}>
                  {PAGE_LABELS[page]}
                </wa-button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <section class="settings-section">
        <h3>{ABOUT[0]}</h3>
        <p class="settings-section-line">{`${ABOUT[1]} ${extensionVersion()}`.trim()}</p>
      </section>
    </section>
  );
}

/** Settings home: the sections in order, one row per mounted page, in the order of MOUNTED_SETTINGS_PAGES. */
export function renderSettingsHome(handlers: SettingsHomeHandlers): HTMLElement {
  return mountPreact(SettingsHomeView, { onOpen: handlers.onOpen });
}
