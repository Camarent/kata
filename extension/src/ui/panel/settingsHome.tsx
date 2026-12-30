import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import { TEXT_SETTINGS_HOME } from "../strings";
import { SettingsNotify, type SettingsNotifyProps } from "./settingsNotify";
import { TEXT_TRANSCRIPTS_LINK } from "./transcripts";

const [
  TITLE,
  CONNECTION,
  SITES,
  JOKES,
  APPEARANCE,
  ALLOWLIST,
  IGNORED,
  CLOUD_KEY,
] = TEXT_SETTINGS_HOME;

/** Models page heading and the short line under it; the Models button label is the heading. Not in the screen inventory. */
export const TEXT_MODELS_PAGE = {
  heading: "Models",
  line: "Start the local model, measure it and pick its engine.",
} as const;

/** Use and limits page button label. Not in the screen inventory. */
export const TEXT_USAGE_PAGE = "Use and limits";

/** About heading of the settings home; the version follows the About line. */
const TEXT_SETTINGS_ABOUT = ["About", "Version"] as const;

/** Settings pages reachable from the settings home. */
export type SettingsPage =
  | "connection"
  | "sites"
  | "jokes"
  | "appearance"
  | "allowlist"
  | "ignored"
  | "models"
  | "cloudKey"
  | "usage"
  | "transcripts";

/** Opens one settings page; the caller swaps the screen. */
interface SettingsHomeHandlers {
  onOpen: (page: SettingsPage) => void;
  /** Daily-notifications switch inputs; the switch is drawn only when given. */
  notify?: SettingsNotifyProps;
  /** Opens the transcript screen; the link is drawn only when given. */
  onTranscripts?: () => void;
}

/** Settings home buttons in display order: one per settings page. */
const SETTINGS_SECTIONS = [
  "connection",
  "sites",
  "jokes",
  "appearance",
  "allowlist",
  "ignored",
  "models",
  "cloudKey",
  "usage",
] as const satisfies readonly SettingsPage[];

/**
 * Pages the settings tab mounts. The home shows one button per entry, so a button exists only for a mounted page.
 * renderSettingsView in sidepanelSettingsView.ts must draw a screen for each entry; the sidepanel test clicks every button.
 */
export const MOUNTED_SETTINGS_PAGES: readonly SettingsPage[] =
  SETTINGS_SECTIONS;

/** Button label of every settings page; typed over all pages so a new page needs a label. */
const PAGE_LABELS: Record<SettingsPage, string> = {
  connection: CONNECTION,
  sites: SITES,
  jokes: JOKES,
  appearance: APPEARANCE,
  allowlist: ALLOWLIST,
  ignored: IGNORED,
  models: TEXT_MODELS_PAGE.heading,
  cloudKey: CLOUD_KEY,
  usage: TEXT_USAGE_PAGE,
  transcripts: TEXT_TRANSCRIPTS_LINK,
};

/** Extension version from the manifest; empty where the extension runtime is absent (unit tests). */
function extensionVersion(): string {
  return globalThis.chrome?.runtime?.getManifest?.().version ?? "";
}

/** Settings home body: the title, one button per settings page in order, then the About line. */
function SettingsHomeView({
  onOpen,
  notify,
  onTranscripts,
}: SettingsHomeHandlers): JSX.Element {
  return (
    <section class="settings-home">
      <h2>{TITLE}</h2>
      <ul>
        {SETTINGS_SECTIONS.map((page) => (
          <li key={page} class="settings-row">
            <wa-button
              type="button"
              appearance="plain"
              class={`btn open-${page}`}
              onClick={() => onOpen(page)}
            >
              {PAGE_LABELS[page]}
            </wa-button>
          </li>
        ))}
        {onTranscripts === undefined ? null : (
          <li class="settings-row">
            <wa-button
              type="button"
              appearance="plain"
              class="btn open-transcripts"
              onClick={onTranscripts}
            >
              {TEXT_TRANSCRIPTS_LINK}
            </wa-button>
          </li>
        )}
      </ul>
      {notify === undefined ? null : <SettingsNotify {...notify} />}
      <section class="settings-section">
        <h3>{TEXT_SETTINGS_ABOUT[0]}</h3>
        <p class="settings-section-line">
          {`${TEXT_SETTINGS_ABOUT[1]} ${extensionVersion()}`.trim()}
        </p>
      </section>
    </section>
  );
}

/** Settings home: one button per mounted page, in the order of MOUNTED_SETTINGS_PAGES, then the About line. */
export function renderSettingsHome(
  handlers: SettingsHomeHandlers,
): HTMLElement {
  return mountPreact(SettingsHomeView, {
    onOpen: handlers.onOpen,
    notify: handlers.notify,
    onTranscripts: handlers.onTranscripts,
  });
}
