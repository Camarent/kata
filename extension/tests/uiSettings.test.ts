import { describe, expect, it, vi } from "vitest";
import type { PanelState } from "../src/sidepanel";
import { settingsPageHandlers } from "../src/sidepanelSettings";
import type { StorageArea } from "../src/tokenStore";
import { ignoredClientHandlers, renderIgnoredList } from "../src/ui/panel/ignoredList";
import { MOUNTED_SETTINGS_PAGES, renderSettingsHome } from "../src/ui/panel/settingsHome";
import {
  renderSettingsAllowlist,
  renderSettingsAppearance,
  renderSettingsConnection,
  renderSettingsJokes,
  renderSettingsSites,
  renderSignOutConfirm,
} from "../src/ui/panel/settingsPages";
import {
  TEXT_IGNORED_LIST,
  TEXT_PIN,
  TEXT_SETTINGS_ALLOWLIST,
  TEXT_SETTINGS_APPEARANCE,
  TEXT_SETTINGS_CONNECTION,
  TEXT_SETTINGS_HOME,
  TEXT_SETTINGS_JOKES,
  TEXT_SETTINGS_SITES,
  TEXT_SIGNOUT_CONFIRM,
} from "../src/ui/strings";

/** Web Awesome form controls render as custom elements: the value and the checked state are properties. */
type WaInput = HTMLElement & { value: string };
type WaSwitch = HTMLElement & { checked: boolean };

/** Button (native or wa-button) with the given visible text inside root; fails the test when there is none. */
function buttonNamed(root: HTMLElement, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>("button, wa-button")].find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** Visible text of the whole screen, one entry per element that has text of its own. */
function allText(root: HTMLElement): string {
  return root.textContent ?? "";
}

describe("settings home", () => {
  it("renders only the rows whose page is mounted", () => {
    const screen = renderSettingsHome({ onOpen: vi.fn() });
    for (const text of [TEXT_SETTINGS_HOME[1], TEXT_SETTINGS_HOME[2], TEXT_SETTINGS_HOME[3], TEXT_SETTINGS_HOME[4], TEXT_SETTINGS_HOME[6], TEXT_SETTINGS_HOME[7]]) {
      expect(allText(screen)).toContain(text);
    }
    // Allowlist has no backend yet, so its row stays hidden.
    expect(allText(screen)).not.toContain(TEXT_SETTINGS_HOME[5]);
    expect(screen.querySelectorAll("li.settings-row")).toHaveLength(MOUNTED_SETTINGS_PAGES.length);
  });

  it("opens the page of every rendered row", () => {
    const onOpen = vi.fn();
    const screen = renderSettingsHome({ onOpen });
    const rows = [...screen.querySelectorAll<HTMLElement>("li.settings-row wa-button")];
    expect(rows).toHaveLength(MOUNTED_SETTINGS_PAGES.length);
    for (const row of rows) row.click();
    expect(onOpen.mock.calls.map(([page]) => page)).toEqual([...MOUNTED_SETTINGS_PAGES]);
  });
});

describe("settings connection", () => {
  it("shows Connected with Sign out and Back", () => {
    const onSignOut = vi.fn();
    const onBack = vi.fn();
    const screen = renderSettingsConnection(
      { baseUrl: "http://localhost:8000", deviceLabel: "laptop", serverUp: true },
      { onSignOut, onBack },
    );
    expect(allText(screen)).toContain(TEXT_SETTINGS_CONNECTION[1]);
    expect(allText(screen)).toContain(TEXT_SETTINGS_CONNECTION[3]);
    expect(allText(screen)).not.toContain(TEXT_SETTINGS_CONNECTION[4]);
    buttonNamed(screen, TEXT_SETTINGS_CONNECTION[5]).click();
    buttonNamed(screen, TEXT_SETTINGS_CONNECTION[6]).click();
    expect(onSignOut).toHaveBeenCalledOnce();
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("shows Server down when the server does not answer", () => {
    const screen = renderSettingsConnection(
      { baseUrl: "http://localhost:8000", deviceLabel: "laptop", serverUp: false },
      { onSignOut: vi.fn() },
    );
    expect(allText(screen)).toContain(TEXT_SETTINGS_CONNECTION[4]);
    expect(allText(screen)).not.toContain(TEXT_SETTINGS_CONNECTION[6]);
  });
});

describe("sign-out confirm", () => {
  it("names the unsynced count when marks wait", () => {
    const screen = renderSignOutConfirm({ unsynced: 5, failed: false }, { onConfirm: vi.fn(), onCancel: vi.fn() });
    expect(allText(screen)).toContain("5 marks are not synced.");
    expect(allText(screen)).not.toContain("Could not sign out.");
  });

  it("shows the live count with the inventory copy for one unsynced mark", () => {
    const screen = renderSignOutConfirm({ unsynced: 1, failed: false }, { onConfirm: vi.fn(), onCancel: vi.fn() });
    expect(allText(screen)).toContain("1 marks are not synced.");
  });

  it("hides the unsynced note with no marks waiting and shows the failure", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const screen = renderSignOutConfirm({ unsynced: 0, failed: true }, { onConfirm, onCancel });
    expect(allText(screen)).not.toContain("not synced");
    expect(allText(screen)).toContain(TEXT_SIGNOUT_CONFIRM[4]);
    buttonNamed(screen, TEXT_SIGNOUT_CONFIRM[2]).click();
    buttonNamed(screen, TEXT_SIGNOUT_CONFIRM[3]).click();
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("catches a rejected confirm without an unhandled rejection", async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error("down"));
    const screen = renderSignOutConfirm({ unsynced: 0, failed: false }, { onConfirm, onCancel: vi.fn() });
    buttonNamed(screen, TEXT_SIGNOUT_CONFIRM[2]).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

describe("settings sites", () => {
  it("shows the empty line with no sites", () => {
    const screen = renderSettingsSites({ sites: [] }, { onRemove: vi.fn() });
    expect(allText(screen)).toContain(TEXT_SETTINGS_SITES[4]);
  });

  it("removes a site through its Remove button", () => {
    const onRemove = vi.fn();
    const screen = renderSettingsSites({ sites: ["example.org"] }, { onRemove });
    expect(allText(screen)).toContain(TEXT_SETTINGS_SITES[1]);
    buttonNamed(screen, TEXT_SETTINGS_SITES[2]).click();
    expect(onRemove).toHaveBeenCalledWith("example.org");
  });
});

describe("settings jokes", () => {
  it("shows the switch state, the interval and the source", () => {
    const onToggle = vi.fn();
    const screen = renderSettingsJokes({ enabled: true, intervalHours: 2, source: "kata" }, { onToggle, onInterval: vi.fn() });
    expect(allText(screen)).toContain(TEXT_SETTINGS_JOKES[1]);
    expect(allText(screen)).toContain(`${TEXT_SETTINGS_JOKES[2]} 2 hours`);
    expect(allText(screen)).toContain("kata");
    const box = screen.querySelector<WaSwitch>("wa-switch");
    expect(box?.hasAttribute("checked")).toBe(true);
    if (box === null) throw new Error("no checkbox");
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("presses the interval preset and reports its hours", () => {
    const onInterval = vi.fn();
    const screen = renderSettingsJokes({ enabled: true, intervalHours: 2, source: "kata" }, { onToggle: vi.fn(), onInterval });
    const four = screen.querySelector<HTMLElement>(".interval-4");
    if (four === null) throw new Error("no interval preset for 4 hours");
    expect(four.getAttribute("aria-pressed")).toBe("false");
    four.dispatchEvent(new Event("click"));
    expect(onInterval).toHaveBeenCalledWith(4);
    expect(screen.querySelector<HTMLElement>(".interval-2")?.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("settings appearance", () => {
  it("marks the chosen theme as pressed and reports the pick", () => {
    const onTheme = vi.fn();
    const screen = renderSettingsAppearance({ theme: "dark" }, { onTheme });
    expect(allText(screen)).toContain(TEXT_SETTINGS_APPEARANCE[1]);
    expect(buttonNamed(screen, TEXT_SETTINGS_APPEARANCE[3]).getAttribute("aria-pressed")).toBe("true");
    expect(buttonNamed(screen, TEXT_SETTINGS_APPEARANCE[2]).getAttribute("aria-pressed")).toBe("false");
    buttonNamed(screen, TEXT_SETTINGS_APPEARANCE[4]).click();
    expect(onTheme).toHaveBeenCalledWith("system");
  });
});

describe("settings allowed sources", () => {
  it("lists both tiers with their notes and the add form", () => {
    const screen = renderSettingsAllowlist(
      { tier1: ["docs.example"], tier2: ["blog.example"] },
      { onAdd: vi.fn(), onPromote: vi.fn(), onRemove: vi.fn() },
    );
    expect(allText(screen)).toContain(TEXT_SETTINGS_ALLOWLIST[1]);
    expect(allText(screen)).toContain(TEXT_SETTINGS_ALLOWLIST[2]);
    expect(allText(screen)).toContain(TEXT_SETTINGS_ALLOWLIST[3]);
    expect(allText(screen)).toContain(TEXT_SETTINGS_ALLOWLIST[5]);
    expect(allText(screen)).toContain(TEXT_SETTINGS_ALLOWLIST[8]);
  });

  it("offers Make Tier 1 only on Tier 2 rows and passes the domain on", () => {
    const onPromote = vi.fn();
    const onRemove = vi.fn();
    const screen = renderSettingsAllowlist(
      { tier1: ["docs.example"], tier2: ["blog.example"] },
      { onAdd: vi.fn(), onPromote, onRemove },
    );
    expect(screen.querySelectorAll(".make-tier1")).toHaveLength(1);
    buttonNamed(screen, TEXT_SETTINGS_ALLOWLIST[6]).click();
    expect(onPromote).toHaveBeenCalledWith("blog.example");
    expect(screen.querySelectorAll(".remove-domain")).toHaveLength(2);
    screen.querySelector<HTMLElement>(".remove-domain")?.click();
    expect(onRemove).toHaveBeenCalledWith("docs.example");
  });

  it("adds the trimmed domain from the form", () => {
    const onAdd = vi.fn();
    const screen = renderSettingsAllowlist({ tier1: [], tier2: [] }, { onAdd, onPromote: vi.fn(), onRemove: vi.fn() });
    const input = screen.querySelector<WaInput>("form wa-input");
    if (input === null) throw new Error("no input");
    input.value = "  new.example ";
    screen.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(onAdd).toHaveBeenCalledWith("new.example");
  });

  it("ignores an empty or blank add-domain submit", () => {
    const onAdd = vi.fn();
    const screen = renderSettingsAllowlist({ tier1: [], tier2: [] }, { onAdd, onPromote: vi.fn(), onRemove: vi.fn() });
    const input = screen.querySelector<WaInput>("form wa-input");
    if (input === null) throw new Error("no input");
    input.value = "   ";
    screen.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("names the add-domain input and keeps the start note out of the form", () => {
    const screen = renderSettingsAllowlist({ tier1: [], tier2: [] }, { onAdd: vi.fn(), onPromote: vi.fn(), onRemove: vi.fn() });
    const input = screen.querySelector<WaInput>("form wa-input");
    expect(input?.getAttribute("aria-label")).toBe(TEXT_SETTINGS_ALLOWLIST[4]);
    expect(input?.getAttribute("name")).toBe("domain");
    expect(screen.querySelector("form")?.textContent).not.toContain(TEXT_SETTINGS_ALLOWLIST[5]);
    expect(allText(screen)).toContain(TEXT_SETTINGS_ALLOWLIST[5]);
  });
});

describe("ignored list", () => {
  it("shows the empty line when nothing is ignored", () => {
    const screen = renderIgnoredList({ rows: [] }, { onRestore: vi.fn(), onUndo: vi.fn() });
    expect(allText(screen)).toContain(TEXT_IGNORED_LIST[2]);
    expect(allText(screen)).toContain(TEXT_IGNORED_LIST[1]);
  });

  it("restores a row and shows Restored. with Undo for that concept", () => {
    const onRestore = vi.fn();
    const onUndo = vi.fn();
    const row = { conceptId: 4, label: "decimals", kind: "word" as const };
    const screen = renderIgnoredList({ rows: [row] }, { onRestore, onUndo });
    expect(allText(screen)).toContain(TEXT_IGNORED_LIST[6]);
    buttonNamed(screen, TEXT_IGNORED_LIST[3]).click();
    expect(onRestore).toHaveBeenCalledWith(4);

    const after = renderIgnoredList({ rows: [], restored: row }, { onRestore, onUndo });
    expect(allText(after)).toContain(`${TEXT_IGNORED_LIST[7]} decimals`);
    buttonNamed(after, "Undo").click();
    expect(onUndo).toHaveBeenCalledWith(4);
  });

  it("a click on the wa-button Restore of a row calls onRestore with its concept id", () => {
    const onRestore = vi.fn();
    const row = { conceptId: 9, label: "fractions", kind: "topic" as const };
    const screen = renderIgnoredList({ rows: [row] }, { onRestore, onUndo: vi.fn() });
    const restore = screen.querySelector<HTMLElement>("li.ignored-row wa-button.restore");
    if (restore === null) throw new Error("no wa-button.restore in the ignored row");
    restore.click();
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith(9);
  });

  it("reaches the core client: Restore unignores, Undo ignores again", async () => {
    const client = { ignoreConcept: vi.fn().mockResolvedValue(undefined), unignoreConcept: vi.fn().mockResolvedValue(undefined) };
    const onChanged = vi.fn();
    const handlers = ignoredClientHandlers(client, onChanged);
    await handlers.onRestore(4);
    expect(client.unignoreConcept).toHaveBeenCalledWith(4);
    expect(client.ignoreConcept).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenLastCalledWith("restore", 4);
    await handlers.onUndo(4);
    expect(client.ignoreConcept).toHaveBeenCalledWith(4);
    expect(onChanged).toHaveBeenLastCalledWith("undo", 4);
  });

  it("does not report a change when the client call fails", async () => {
    const client = { ignoreConcept: vi.fn(), unignoreConcept: vi.fn().mockRejectedValue(new Error("down")) };
    const onChanged = vi.fn();
    await expect(ignoredClientHandlers(client, onChanged).onRestore(4)).rejects.toThrow("down");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("keeps the row when the Restore handler rejects, without an unhandled rejection", async () => {
    const onRestore = vi.fn().mockRejectedValue(new Error("down"));
    const row = { conceptId: 4, label: "decimals", kind: "word" as const };
    const screen = renderIgnoredList({ rows: [row] }, { onRestore, onUndo: vi.fn() });
    buttonNamed(screen, TEXT_IGNORED_LIST[3]).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onRestore).toHaveBeenCalledWith(4);
    expect(allText(screen)).toContain("decimals");
    expect(allText(screen)).not.toContain(TEXT_IGNORED_LIST[7]);
  });

  it("shows the restore-failed line and keeps the row when the client rejects", async () => {
    const client = { ignoreConcept: vi.fn(), unignoreConcept: vi.fn().mockRejectedValue(new Error("down")) };
    const row = { conceptId: 4, label: "decimals", kind: "word" as const };
    const screen = renderIgnoredList({ rows: [row] }, ignoredClientHandlers(client, vi.fn()));
    buttonNamed(screen, TEXT_IGNORED_LIST[3]).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.unignoreConcept).toHaveBeenCalledWith(4);
    expect(allText(screen)).toContain(TEXT_IGNORED_LIST[8]);
    expect(allText(screen)).toContain("decimals");
    expect(allText(screen)).not.toContain(TEXT_IGNORED_LIST[7]);
  });

  it("keeps the Restored line when the Undo handler rejects, without an unhandled rejection", async () => {
    const onUndo = vi.fn().mockRejectedValue(new Error("down"));
    const row = { conceptId: 4, label: "decimals", kind: "word" as const };
    const screen = renderIgnoredList({ rows: [], restored: row }, { onRestore: vi.fn(), onUndo });
    buttonNamed(screen, TEXT_PIN[6]).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onUndo).toHaveBeenCalledWith(4);
    expect(allText(screen)).toContain(`${TEXT_IGNORED_LIST[7]} decimals`);
  });

  it("logs a failing redraw after a successful core call instead of failing the Restore", async () => {
    const client = { ignoreConcept: vi.fn(), unignoreConcept: vi.fn().mockResolvedValue(undefined) };
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const onChanged = vi.fn().mockImplementation(() => {
      throw new Error("redraw");
    });
    try {
      await expect(ignoredClientHandlers(client, onChanged).onRestore(4)).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
    }
  });

  it("shows Back only with a handler", () => {
    const onBack = vi.fn();
    const screen = renderIgnoredList({ rows: [] }, { onRestore: vi.fn(), onUndo: vi.fn(), onBack });
    buttonNamed(screen, TEXT_IGNORED_LIST[4]).click();
    expect(onBack).toHaveBeenCalledOnce();
    const bare = renderIgnoredList({ rows: [] }, { onRestore: vi.fn(), onUndo: vi.fn() });
    expect(bare.querySelector(".back")).toBeNull();
  });
});

/** In-memory storage area: the settings store reads and writes through get, set and remove. */
function memoryArea(initial: Record<string, unknown>): StorageArea & { items: Record<string, unknown> } {
  const items: Record<string, unknown> = { ...initial };
  return {
    items,
    get: (key) => Promise.resolve(key in items ? { [key]: items[key] } : {}),
    set: (update) => {
      Object.assign(items, update);
      return Promise.resolve();
    },
    remove: (key) => {
      delete items[key];
      return Promise.resolve();
    },
  };
}

/** A signed-in panel state with no settings loaded yet. */
function panelState(): PanelState {
  return { session: { baseUrl: "https://kata.example" }, rows: [], status: { kind: "idle" }, knownBlocks: new Set() };
}

describe("settings page handlers", () => {
  it("loads the stored sites on open and shows the empty list when none are stored", async () => {
    const state = panelState();
    const draw = vi.fn();
    const handlers = settingsPageHandlers({ area: memoryArea({}), state, draw, disconnect: vi.fn() });
    await handlers.open("sites");
    expect(state.settingsPage).toBe("sites");
    expect(state.settings).toEqual({ sites: [], jokesEnabled: true, jokeIntervalHours: 2, theme: "system" });
    expect(draw).toHaveBeenCalled();
  });

  it("removes one site on a press and writes the store", async () => {
    const area = memoryArea({ "kata.autoScanSites": ["https://a.example", "https://b.example"] });
    const state = panelState();
    const handlers = settingsPageHandlers({ area, state, draw: vi.fn(), disconnect: vi.fn() });
    await handlers.open("sites");
    expect(state.settings?.sites).toEqual(["https://a.example", "https://b.example"]);
    await handlers.onRemoveSite("https://a.example");
    expect(area.items["kata.autoScanSites"]).toEqual(["https://b.example"]);
    expect(state.settings?.sites).toEqual(["https://b.example"]);
  });

  it("writes the joke switch and the theme through the store", async () => {
    const area = memoryArea({});
    const state = panelState();
    const handlers = settingsPageHandlers({ area, state, draw: vi.fn(), disconnect: vi.fn() });
    await handlers.open("jokes");
    await handlers.onToggleJokes(false);
    expect(area.items["kata.jokesEnabled"]).toBe(false);
    expect(state.settings?.jokesEnabled).toBe(false);
    await handlers.onJokeInterval(8);
    expect(area.items["kata.jokeIntervalHours"]).toBe(8);
    expect(state.settings?.jokeIntervalHours).toBe(8);
    await handlers.onTheme("dark");
    expect(area.items["kata.theme"]).toBe("dark");
    expect(state.settings?.theme).toBe("dark");
  });

  it("asks before sign-out: cancel keeps the session and clears the confirm", () => {
    const state = panelState();
    const disconnect = vi.fn();
    const handlers = settingsPageHandlers({ area: memoryArea({}), state, draw: vi.fn(), disconnect });
    handlers.onSignOutOpen();
    expect(state.signOutConfirm).toEqual({ failed: false });
    handlers.onSignOutCancel();
    expect(state.signOutConfirm).toBeNull();
    expect(disconnect).not.toHaveBeenCalled();
  });

  it("confirm disconnects and clears the confirm when the session is gone", async () => {
    const state = panelState();
    const disconnect = vi.fn(() => {
      state.session = null;
    });
    const handlers = settingsPageHandlers({ area: memoryArea({}), state, draw: vi.fn(), disconnect });
    handlers.onSignOutOpen();
    await handlers.onSignOutConfirm();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(state.signOutConfirm).toBeNull();
  });

  it("confirm marks the sign-out failed when the session survives", async () => {
    const state = panelState();
    const handlers = settingsPageHandlers({ area: memoryArea({}), state, draw: vi.fn(), disconnect: vi.fn() });
    handlers.onSignOutOpen();
    await handlers.onSignOutConfirm();
    expect(state.signOutConfirm).toEqual({ failed: true });
  });

  it("back from a page clears the page and the confirm", () => {
    const state = panelState();
    state.settingsPage = "connection";
    const handlers = settingsPageHandlers({ area: memoryArea({}), state, draw: vi.fn(), disconnect: vi.fn() });
    handlers.onSignOutOpen();
    handlers.onBack();
    expect(state.settingsPage).toBeNull();
    expect(state.signOutConfirm).toBeNull();
  });
});
