import { describe, expect, it } from "vitest";
import { SETTINGS_KEYS, SettingsStore } from "../src/settingsStore";
import type { StorageArea } from "../src/tokenStore";

/** In-memory stand-in for chrome.storage.local. */
function fakeArea(initial: Record<string, unknown> = {}): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = { ...initial };
  return {
    data,
    async get(key: string) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items);
    },
    async remove(key: string) {
      delete data[key];
    },
  };
}

const ORIGIN_A = "https://a.example";
const ORIGIN_B = "https://b.example";

describe("SettingsStore", () => {
  it("returns the defaults when nothing is stored", async () => {
    const store = new SettingsStore(fakeArea());
    expect(await store.autoScanSites()).toEqual([]);
    expect(await store.jokesEnabled()).toBe(true);
    expect(await store.jokeIntervalHours()).toBe(2);
    expect(await store.theme()).toBe("system");
  });

  it("adds a site once and removes it", async () => {
    const area = fakeArea();
    const store = new SettingsStore(area);
    await store.addAutoScanSite(ORIGIN_A);
    await store.addAutoScanSite(ORIGIN_A);
    await store.addAutoScanSite(ORIGIN_B);
    expect(await store.autoScanSites()).toEqual([ORIGIN_A, ORIGIN_B]);
    await store.removeAutoScanSite(ORIGIN_A);
    expect(await store.autoScanSites()).toEqual([ORIGIN_B]);
    expect(area.data[SETTINGS_KEYS.autoScanSites]).toEqual([ORIGIN_B]);
  });

  it("falls back to the defaults for corrupt stored values", async () => {
    const store = new SettingsStore(
      fakeArea({
        [SETTINGS_KEYS.autoScanSites]: "https://a.example",
        [SETTINGS_KEYS.jokesEnabled]: "yes",
        [SETTINGS_KEYS.jokeIntervalHours]: -1,
        [SETTINGS_KEYS.theme]: "neon",
      }),
    );
    expect(await store.autoScanSites()).toEqual([]);
    expect(await store.jokesEnabled()).toBe(true);
    expect(await store.jokeIntervalHours()).toBe(2);
    expect(await store.theme()).toBe("system");
  });

  it("writes each setting to its own key", async () => {
    const area = fakeArea();
    const store = new SettingsStore(area);
    await store.setJokesEnabled(false);
    await store.setJokeIntervalHours(4);
    await store.setTheme("dark");
    await store.addAutoScanSite(ORIGIN_A);
    expect(area.data[SETTINGS_KEYS.jokesEnabled]).toBe(false);
    expect(area.data[SETTINGS_KEYS.jokeIntervalHours]).toBe(4);
    expect(area.data[SETTINGS_KEYS.theme]).toBe("dark");
    expect(area.data[SETTINGS_KEYS.autoScanSites]).toEqual([ORIGIN_A]);
    expect(Object.keys(area.data).sort()).toEqual(
      [
        SETTINGS_KEYS.autoScanSites,
        SETTINGS_KEYS.jokeIntervalHours,
        SETTINGS_KEYS.jokesEnabled,
        SETTINGS_KEYS.theme,
      ].sort(),
    );
    for (const key of Object.keys(area.data)) expect(key.startsWith("kata.")).toBe(true);
  });

  it("rejects a joke interval that is not a finite number above zero", async () => {
    const store = new SettingsStore(fakeArea());
    await expect(store.setJokeIntervalHours(0)).rejects.toThrow();
    await expect(store.setJokeIntervalHours(Number.NaN)).rejects.toThrow();
  });

  it("reads focus mode as off when nothing or a non-number is stored", async () => {
    expect(await new SettingsStore(fakeArea()).focusEnds()).toBeNull();
    const area = fakeArea({ [SETTINGS_KEYS.focusEndsAt]: "soon" });
    expect(await new SettingsStore(area).focusEnds()).toBeNull();
  });

  it("writes and reads the focus end time, and null turns focus off", async () => {
    const area = fakeArea();
    const store = new SettingsStore(area);
    await store.setFocusEnds(1_700_000_000_000);
    expect(await store.focusEnds()).toBe(1_700_000_000_000);
    await store.setFocusEnds(null);
    expect(await store.focusEnds()).toBeNull();
  });

  it("rejects a focus end time that is not finite", async () => {
    const store = new SettingsStore(fakeArea());
    await expect(store.setFocusEnds(Number.NaN)).rejects.toThrow();
    await expect(store.setFocusEnds(Number.POSITIVE_INFINITY)).rejects.toThrow();
  });
});
