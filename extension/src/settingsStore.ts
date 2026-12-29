import { LOCAL_CALL_CONCURRENCY_CAP, LOCAL_CALL_CONCURRENCY_DEFAULT, SCAN_CHUNK_CAP } from "./config";
import type { StorageArea } from "./tokenStore";

/** Storage keys, one per setting. Each key holds one value; all are prefixed kata. */
export const SETTINGS_KEYS = {
  autoScanSites: "kata.autoScanSites",
  jokesEnabled: "kata.jokesEnabled",
  jokeIntervalHours: "kata.jokeIntervalHours",
  theme: "kata.theme",
  jokeShownAt: "kata.jokeShownAt",
  focusEndsAt: "kata.focusEndsAt",
  localConcurrency: "kata.localConcurrency",
  rescanAutoParts: "kata.rescanAutoParts",
} as const;

/** Default parts a rescan sends without asking: a quarter of the part cap of one scan. */
export const RESCAN_AUTO_PARTS_DEFAULT = Math.floor(SCAN_CHUNK_CAP / 4);

/** Theme choices. "system" follows the browser setting. */
const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];

/** Defaults used when a key is missing or holds a bad value. */
const SETTINGS_DEFAULTS = {
  autoScanSites: [] as readonly string[],
  jokesEnabled: true,
  jokeIntervalHours: 2,
  theme: "system",
} as const satisfies {
  autoScanSites: readonly string[];
  jokesEnabled: boolean;
  jokeIntervalHours: number;
  theme: Theme;
};

/** True when value is a list of strings (origins). */
function isOriginList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** True when value is a boolean. */
function isBoolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

/** True when value is a finite number above zero. */
function isInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** True when value is an epoch time in milliseconds. */
function isEpochMs(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

const MS_PER_HOUR = 60 * 60 * 1000;

/** True when a joke is due: none shown yet, or at least intervalHours passed since shownAt (epoch ms). */
function isJokeDue(shownAt: number | null, intervalHours: number, nowMs: number): boolean {
  return shownAt === null || nowMs - shownAt >= intervalHours * MS_PER_HOUR;
}

/** True when value is a whole number from 0 to the part cap. */
function isPartCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= SCAN_CHUNK_CAP;
}

/** True when value is one of THEMES. */
function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

/**
 * User settings kept in extension storage. Each read returns the stored value, or the
 * default when the key is missing or holds a bad value. Each write changes only its own key.
 */
export class SettingsStore {
  constructor(private readonly area: StorageArea) {}

  /** Origins that are scanned on page load, without duplicates. */
  async autoScanSites(): Promise<readonly string[]> {
    const value = await this.read(SETTINGS_KEYS.autoScanSites);
    return isOriginList(value) ? value : SETTINGS_DEFAULTS.autoScanSites;
  }

  /** Adds an origin to the auto-scan list. Adding one already listed changes nothing. */
  async addAutoScanSite(origin: string): Promise<void> {
    const sites = await this.autoScanSites();
    if (sites.includes(origin)) return;
    await this.write(SETTINGS_KEYS.autoScanSites, [...sites, origin]);
  }

  /** Removes an origin from the auto-scan list. An origin not listed changes nothing. */
  async removeAutoScanSite(origin: string): Promise<void> {
    const sites = await this.autoScanSites();
    await this.write(
      SETTINGS_KEYS.autoScanSites,
      sites.filter((site) => site !== origin),
    );
  }

  /** True when joke messages are on. */
  async jokesEnabled(): Promise<boolean> {
    const value = await this.read(SETTINGS_KEYS.jokesEnabled);
    return isBoolean(value) ? value : SETTINGS_DEFAULTS.jokesEnabled;
  }

  /** Turns joke messages on or off. */
  async setJokesEnabled(enabled: boolean): Promise<void> {
    await this.write(SETTINGS_KEYS.jokesEnabled, enabled);
  }

  /** Hours between joke messages. */
  async jokeIntervalHours(): Promise<number> {
    const value = await this.read(SETTINGS_KEYS.jokeIntervalHours);
    return isInterval(value) ? value : SETTINGS_DEFAULTS.jokeIntervalHours;
  }

  /** Sets the hours between joke messages. Must be a finite number above zero. */
  async setJokeIntervalHours(hours: number): Promise<void> {
    if (!isInterval(hours)) throw new Error("joke interval must be a finite number above zero");
    await this.write(SETTINGS_KEYS.jokeIntervalHours, hours);
  }

  /** The theme choice: light, dark or system. */
  async theme(): Promise<Theme> {
    const value = await this.read(SETTINGS_KEYS.theme);
    return isTheme(value) ? value : SETTINGS_DEFAULTS.theme;
  }

  /** Sets the theme choice. */
  async setTheme(theme: Theme): Promise<void> {
    await this.write(SETTINGS_KEYS.theme, theme);
  }

  /** Epoch ms of the last joke the card showed, or null when none was shown. */
  async jokeShownAt(): Promise<number | null> {
    const value = await this.read(SETTINGS_KEYS.jokeShownAt);
    return isEpochMs(value) ? value : null;
  }

  /** Records the time (epoch ms) of a joke the card showed. */
  async markJokeShown(at: number): Promise<void> {
    await this.write(SETTINGS_KEYS.jokeShownAt, at);
  }

  /** Epoch ms when focus mode ends, or null when focus is off (never set, or a non-number stored). */
  async focusEnds(): Promise<number | null> {
    const value = await this.read(SETTINGS_KEYS.focusEndsAt);
    return isEpochMs(value) ? value : null;
  }

  /** Sets the focus mode end time (epoch ms); null turns focus off. A non-finite time is rejected. */
  async setFocusEnds(endsAt: number | null): Promise<void> {
    if (endsAt !== null && !Number.isFinite(endsAt)) throw new Error("focus end time must be a finite number");
    await this.write(SETTINGS_KEYS.focusEndsAt, endsAt);
  }

  /** How many local model calls the relay answers at once: a whole number from 1 to the cap, the default when unset or not a number. */
  async localConcurrency(): Promise<number> {
    const value = await this.read(SETTINGS_KEYS.localConcurrency);
    if (typeof value !== "number" || !Number.isInteger(value)) return LOCAL_CALL_CONCURRENCY_DEFAULT;
    return Math.min(Math.max(value, 1), LOCAL_CALL_CONCURRENCY_CAP);
  }

  /** How many changed parts a rescan sends without asking: a whole number from 0 to the part cap, the default when unset or bad. */
  async rescanAutoParts(): Promise<number> {
    const value = await this.read(SETTINGS_KEYS.rescanAutoParts);
    return isPartCount(value) ? value : RESCAN_AUTO_PARTS_DEFAULT;
  }

  /** Sets how many changed parts a rescan sends without asking. Must be a whole number from 0 to the part cap. */
  async setRescanAutoParts(parts: number): Promise<void> {
    if (!isPartCount(parts)) throw new Error(`rescan parts limit must be a whole number from 0 to ${SCAN_CHUNK_CAP}`);
    await this.write(SETTINGS_KEYS.rescanAutoParts, parts);
  }

  private async read(key: string): Promise<unknown> {
    const items = await this.area.get(key);
    return items[key];
  }

  private async write(key: string, value: unknown): Promise<void> {
    await this.area.set({ [key]: value });
  }
}

/** The card's joke timing: a joke is due when jokes are on and the interval since the last shown one has passed. */
export interface JokeSchedule {
  isDue(): Promise<boolean>;
  /** Records that a joke was shown now. */
  markShown(): Promise<void>;
}

/** The joke schedule over the settings store; `clock` gives the time in epoch ms. */
export function storedJokeSchedule(area: StorageArea, clock: () => number): JokeSchedule {
  const store = new SettingsStore(area);
  return {
    async isDue(): Promise<boolean> {
      if (!(await store.jokesEnabled())) return false;
      return isJokeDue(await store.jokeShownAt(), await store.jokeIntervalHours(), clock());
    },
    markShown: () => store.markJokeShown(clock()),
  };
}
