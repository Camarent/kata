import type { StorageArea } from "./tokenStore";

/** Storage keys, one per setting. Each key holds one value; all are prefixed kata. */
export const SETTINGS_KEYS = {
  autoScanSites: "kata.autoScanSites",
  jokesEnabled: "kata.jokesEnabled",
  jokeIntervalHours: "kata.jokeIntervalHours",
  theme: "kata.theme",
} as const;

/** Theme choices. "system" follows the browser setting. */
export const THEMES = ["light", "dark", "system"] as const;
export type Theme = (typeof THEMES)[number];

/** Defaults used when a key is missing or holds a bad value. */
export const SETTINGS_DEFAULTS = {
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

  private async read(key: string): Promise<unknown> {
    const items = await this.area.get(key);
    return items[key];
  }

  private async write(key: string, value: unknown): Promise<void> {
    await this.area.set({ [key]: value });
  }
}
