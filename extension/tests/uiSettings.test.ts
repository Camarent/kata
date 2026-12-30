// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PanelState } from "../src/sidepanel";
import {
  requestActiveSite,
  settingsPageHandlers,
  type SiteGrantApi,
} from "../src/sidepanelSettings";
import type { StorageArea } from "../src/tokenStore";
import { refusalText } from "../src/ui/failureMessages";
import {
  ignoredClientHandlers,
  renderIgnoredList,
} from "../src/ui/panel/ignoredList";
import {
  MOUNTED_SETTINGS_PAGES,
  TEXT_USAGE_PAGE,
  renderSettingsHome,
} from "../src/ui/panel/settingsHome";
import {
  parseParts,
  renderSettingsUsage,
  TEXT_USAGE_BODY,
  type UsageActions,
  type UsageProps,
} from "../src/ui/panel/settingsUsage";
import { renderSettingsView } from "../src/sidepanelSettingsView";
import { buildPanelHandlers } from "../src/sidepanelHandlers";
import {
  renderSettingsAppearance,
  renderSettingsJokes,
  renderSettingsSites,
} from "../src/ui/panel/settingsPages";
import { EMPTY_QUIZ_SOURCE_ADD, renderSettingsAllowlist } from "../src/ui/panel/settingsAllowlist";
import { BackButton } from "../src/ui/panel/backButton";
import { mountPreact } from "../src/ui/jsx/mount";
import {
  renderSettingsConnection,
  renderSignOutConfirm,
} from "../src/ui/panel/settingsAccount";
import {
  TEXT_IGNORED_LIST,
  JOKE_SOURCE_OPTIONS,
  TEXT_PIN,
  OFF_INVENTORY_SETTINGS_ALLOWLIST,
  TEXT_SETTINGS_ALLOWLIST,
  TEXT_SETTINGS_APPEARANCE,
  TEXT_SETTINGS_CONNECTION,
  TEXT_SETTINGS_HOME,
  TEXT_SETTINGS_JOKES,
  TEXT_SETTINGS_SITES,
  TEXT_SIGNOUT_CONFIRM,
} from "../src/ui/strings";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Button (native or wa-button) with the given visible text inside root; fails the test when there is none. */
function buttonNamed(root: HTMLElement, text: string): HTMLElement {
  const found = [
    ...root.querySelectorAll<HTMLElement>("button, wa-button"),
  ].find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** The button whose accessible name (aria-label) is label; icon-only buttons have no text. */
function buttonLabelled(root: HTMLElement, label: string): HTMLElement {
  const found = [
    ...root.querySelectorAll<HTMLElement>("button, wa-button"),
  ].find((b) => b.getAttribute("aria-label") === label);
  if (found === undefined) throw new Error(`no button labelled "${label}"`);
  return found;
}

/** Visible text of the whole screen, one entry per element that has text of its own. */
function allText(root: HTMLElement): string {
  return root.textContent ?? "";
}

describe("settings home", () => {
  it("shows one button per settings page, in the reference order", () => {
    const screen = renderSettingsHome({ onOpen: vi.fn() });
    const labels = [
      ...screen.querySelectorAll<HTMLElement>("li.settings-row wa-button"),
    ].map((b) => b.textContent);
    expect(labels).toEqual([
      TEXT_SETTINGS_HOME[1],
      TEXT_SETTINGS_HOME[2],
      TEXT_SETTINGS_HOME[3],
      TEXT_SETTINGS_HOME[4],
      TEXT_SETTINGS_HOME[5],
      TEXT_SETTINGS_HOME[6],
      "Models",
      TEXT_SETTINGS_HOME[7],
      TEXT_USAGE_PAGE,
    ]);
    expect(screen.querySelectorAll("li.settings-row")).toHaveLength(
      MOUNTED_SETTINGS_PAGES.length,
    );
  });

  it("has no Start or Measure button: those live on the Models page", () => {
    const screen = renderSettingsHome({ onOpen: vi.fn() });
    expect(
      screen.querySelector("button.modelhost-start, button.modelhost-measure"),
    ).toBeNull();
  });

  it("opens the page of every rendered row", () => {
    const onOpen = vi.fn();
    const screen = renderSettingsHome({ onOpen });
    const rows = [
      ...screen.querySelectorAll<HTMLElement>("li.settings-row wa-button"),
    ];
    expect(rows).toHaveLength(MOUNTED_SETTINGS_PAGES.length);
    for (const row of rows) row.click();
    expect(onOpen.mock.calls.map(([page]) => page)).toEqual([
      ...MOUNTED_SETTINGS_PAGES,
    ]);
  });

  it("draws every row as a plain wa-button, not a filled one", () => {
    const screen = renderSettingsHome({ onOpen: vi.fn() });
    const rows = [
      ...screen.querySelectorAll<HTMLElement>("li.settings-row wa-button"),
    ];
    expect(rows).toHaveLength(MOUNTED_SETTINGS_PAGES.length);
    for (const row of rows)
      expect(row.getAttribute("appearance"), row.textContent ?? "").toBe(
        "plain",
      );
  });

  it("shows the About heading with the version line under the buttons", () => {
    vi.stubGlobal("chrome", {
      runtime: { getManifest: () => ({ version: "9.8.7" }) },
    });
    const screen = renderSettingsHome({ onOpen: vi.fn() });
    expect(
      screen.querySelector("section.settings-section h3")?.textContent,
    ).toBe("About");
    expect(screen.querySelector("p.settings-section-line")?.textContent).toBe(
      "Version 9.8.7",
    );
  });
});

describe("settings connection", () => {
  it("shows Connected with Sign out and Back", () => {
    const onSignOut = vi.fn();
    const onBack = vi.fn();
    const screen = renderSettingsConnection(
      {
        baseUrl: "http://localhost:8000",
        deviceLabel: "laptop",
        serverUp: true,
      },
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
      {
        baseUrl: "http://localhost:8000",
        deviceLabel: "laptop",
        serverUp: false,
      },
      { onSignOut: vi.fn() },
    );
    expect(allText(screen)).toContain(TEXT_SETTINGS_CONNECTION[4]);
    expect(allText(screen)).not.toContain(TEXT_SETTINGS_CONNECTION[6]);
  });
});

describe("sign-out confirm", () => {
  it("names the unsynced count when marks wait", () => {
    const screen = renderSignOutConfirm(
      { unsynced: 5, failed: false },
      { onConfirm: vi.fn(), onCancel: vi.fn() },
    );
    expect(allText(screen)).toContain("5 marks are not synced.");
    expect(allText(screen)).not.toContain("Could not sign out.");
  });

  it("shows no unsynced warning and a red-outlined Sign out when no marks wait", () => {
    const screen = renderSignOutConfirm(
      { unsynced: 0, failed: false },
      { onConfirm: vi.fn(), onCancel: vi.fn() },
    );
    expect(allText(screen)).not.toContain("not synced");
    const confirm = buttonNamed(screen, TEXT_SIGNOUT_CONFIRM[2]);
    expect(confirm.getAttribute("variant")).toBe("danger");
    expect(confirm.getAttribute("appearance")).toBe("outlined");
  });

  it("shows the live count with the inventory copy for one unsynced mark", () => {
    const screen = renderSignOutConfirm(
      { unsynced: 1, failed: false },
      { onConfirm: vi.fn(), onCancel: vi.fn() },
    );
    expect(allText(screen)).toContain("1 mark is not synced.");
  });

  it("hides the unsynced note with no marks waiting and shows the failure", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const screen = renderSignOutConfirm(
      { unsynced: 0, failed: true },
      { onConfirm, onCancel },
    );
    expect(allText(screen)).not.toContain("not synced");
    expect(allText(screen)).toContain(TEXT_SIGNOUT_CONFIRM[4]);
    buttonNamed(screen, TEXT_SIGNOUT_CONFIRM[2]).click();
    buttonNamed(screen, TEXT_SIGNOUT_CONFIRM[3]).click();
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("catches a rejected confirm without an unhandled rejection", async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error("down"));
    const screen = renderSignOutConfirm(
      { unsynced: 0, failed: false },
      { onConfirm, onCancel: vi.fn() },
    );
    buttonNamed(screen, TEXT_SIGNOUT_CONFIRM[2]).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

describe("settings sites", () => {
  it("shows the empty line with no sites", () => {
    const screen = renderSettingsSites(
      { sites: [], error: null },
      { onRemove: vi.fn(), onAdd: vi.fn() },
    );
    expect(allText(screen)).toContain(TEXT_SETTINGS_SITES[4]);
  });

  it("shows the refusal text of a failed add", () => {
    const screen = renderSettingsSites(
      { sites: [], error: "page has no usable URL" },
      { onRemove: vi.fn(), onAdd: vi.fn() },
    );
    expect(allText(screen)).toContain("page has no usable URL");
  });

  it("removes a site through its Remove button", () => {
    const onRemove = vi.fn();
    const screen = renderSettingsSites(
      { sites: ["example.org"], error: null },
      { onRemove, onAdd: vi.fn() },
    );
    expect(allText(screen)).toContain(TEXT_SETTINGS_SITES[1]);
    buttonNamed(screen, TEXT_SETTINGS_SITES[2]).click();
    expect(onRemove).toHaveBeenCalledWith("example.org");
  });

  it("shows one row per site, each with its own Remove button", () => {
    const onRemove = vi.fn();
    const screen = renderSettingsSites(
      { sites: ["a.example", "b.example"], error: null },
      { onRemove, onAdd: vi.fn() },
    );
    expect(screen.querySelectorAll("li.site-row")).toHaveLength(2);
    expect(screen.querySelectorAll("wa-button.remove-site")).toHaveLength(2);
    buttonNamed(
      screen.querySelectorAll("li.site-row")[1] as HTMLElement,
      TEXT_SETTINGS_SITES[2],
    ).click();
    expect(onRemove).toHaveBeenCalledOnce();
    expect(onRemove).toHaveBeenCalledWith("b.example");
  });

  it("adds the current site through its Add this site button", () => {
    const onAdd = vi.fn();
    const screen = renderSettingsSites(
      { sites: [], error: null },
      { onRemove: vi.fn(), onAdd },
    );
    buttonNamed(screen, TEXT_SETTINGS_SITES[5]).click();
    expect(onAdd).toHaveBeenCalledOnce();
  });
});

describe("settings jokes", () => {
  it("shows the checkbox state and reports a toggle", () => {
    const onToggle = vi.fn();
    const screen = renderSettingsJokes(
      { enabled: true, intervalHours: 2 },
      { onToggle, onInterval: vi.fn() },
    );
    expect(allText(screen)).toContain(TEXT_SETTINGS_JOKES[1]);
    const box = screen.querySelector<HTMLInputElement>(
      "section.settings-jokes input[type=checkbox]",
    );
    if (box === null) throw new Error("no checkbox");
    expect(box.checked).toBe(true);
    box.checked = false;
    box.dispatchEvent(new Event("change"));
    expect(onToggle).toHaveBeenCalledWith(false);
  });

  it("lists the prototype interval choices with the stored one selected", () => {
    const screen = renderSettingsJokes(
      { enabled: true, intervalHours: 2 },
      { onToggle: vi.fn(), onInterval: vi.fn() },
    );
    expect(allText(screen)).toContain(TEXT_SETTINGS_JOKES[2]);
    const select = screen.querySelector<HTMLSelectElement>(".interval-select");
    if (select === null) throw new Error("no interval select");
    expect(
      Array.from(select.options).map((option) => option.textContent),
    ).toEqual(["1 hour", "2 hours", "4 hours", "8 hours"]);
    expect(select.value).toBe("2");
  });

  it("keeps a stored interval that is not listed as the selected option", () => {
    const screen = renderSettingsJokes(
      { enabled: true, intervalHours: 12 },
      { onToggle: vi.fn(), onInterval: vi.fn() },
    );
    const select = screen.querySelector<HTMLSelectElement>(".interval-select");
    if (select === null) throw new Error("no interval select");
    expect(select.value).toBe("12");
    expect(select.selectedOptions[0]?.textContent).toBe("12 hours");
  });

  it("reports the hours of the picked interval", () => {
    const onInterval = vi.fn();
    const screen = renderSettingsJokes(
      { enabled: true, intervalHours: 2 },
      { onToggle: vi.fn(), onInterval },
    );
    const select = screen.querySelector<HTMLSelectElement>(".interval-select");
    if (select === null) throw new Error("no interval select");
    select.value = "8";
    select.dispatchEvent(new Event("change"));
    expect(onInterval).toHaveBeenCalledWith(8);
  });

  it("lists JokeAPI first and marks the other source as needing the backend", () => {
    const screen = renderSettingsJokes(
      { enabled: true, intervalHours: 2 },
      { onToggle: vi.fn(), onInterval: vi.fn() },
    );
    const options = screen.querySelectorAll<HTMLOptionElement>(
      ".source-select option",
    );
    expect(options[0]?.textContent).toBe(JOKE_SOURCE_OPTIONS[0]);
    expect(options[1]?.textContent).toContain("needs backend: jokeSource");
    expect(options[1]?.disabled).toBe(true);
    expect(allText(screen)).not.toContain("Core server");
  });
});

describe("settings appearance", () => {
  it("marks the chosen theme as pressed and reports the pick", () => {
    const onTheme = vi.fn();
    const screen = renderSettingsAppearance({ theme: "dark" }, { onTheme });
    expect(allText(screen)).toContain(TEXT_SETTINGS_APPEARANCE[1]);
    expect(
      buttonNamed(screen, TEXT_SETTINGS_APPEARANCE[3]).getAttribute(
        "aria-pressed",
      ),
    ).toBe("true");
    expect(
      buttonNamed(screen, TEXT_SETTINGS_APPEARANCE[2]).getAttribute(
        "aria-pressed",
      ),
    ).toBe("false");
    expect(
      buttonNamed(screen, TEXT_SETTINGS_APPEARANCE[3]).getAttribute(
        "appearance",
      ),
    ).toBe("filled");
    expect(
      buttonNamed(screen, TEXT_SETTINGS_APPEARANCE[2]).getAttribute(
        "appearance",
      ),
    ).toBe("outlined");
    buttonNamed(screen, TEXT_SETTINGS_APPEARANCE[4]).click();
    expect(onTheme).toHaveBeenCalledWith("system");
  });
});

describe("settings allowed sources", () => {
  it("shows the empty page: title, free-to-read note, the add form and Back, with no tier lists", () => {
    const onBack = vi.fn();
    const screen = renderSettingsAllowlist(undefined, EMPTY_QUIZ_SOURCE_ADD, { onBack });
    expect(allText(screen)).toContain(TEXT_SETTINGS_ALLOWLIST[0]);
    expect(allText(screen)).toContain(TEXT_SETTINGS_ALLOWLIST[8]);
    expect(
      screen.querySelector(".make-tier1, .remove-domain, form"),
    ).toBeNull();
    expect(screen.querySelector(".quiz-source-address")).not.toBeNull();
    buttonNamed(screen, TEXT_SETTINGS_ALLOWLIST[9]).click();
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("draws trusted rows with tier label and Remove, and pending rows with Trust and Remove", () => {
    const screen = renderSettingsAllowlist(
      {
        trusted: [{ id: 4, host: "wiki.example", tier: 1 }],
        pending: [{ id: 9, host: "notes.example" }],
      },
      EMPTY_QUIZ_SOURCE_ADD,
      { onBack: vi.fn(), onRemove: vi.fn(), onTrust: vi.fn() },
    );
    expect(allText(screen)).toContain("wiki.example");
    expect(allText(screen)).toContain(TEXT_SETTINGS_ALLOWLIST[1]);
    expect(allText(screen)).toContain(OFF_INVENTORY_SETTINGS_ALLOWLIST[0]);
    expect(allText(screen)).toContain("notes.example");
    expect(allText(screen)).toContain(OFF_INVENTORY_SETTINGS_ALLOWLIST[1]);
  });

  it("passes the row id to Trust and Remove handlers", () => {
    const onRemove = vi.fn();
    const onTrust = vi.fn();
    const screen = renderSettingsAllowlist(
      {
        trusted: [{ id: 4, host: "wiki.example", tier: 2 }],
        pending: [{ id: 9, host: "notes.example" }],
      },
      EMPTY_QUIZ_SOURCE_ADD,
      { onRemove, onTrust },
    );
    buttonNamed(screen, OFF_INVENTORY_SETTINGS_ALLOWLIST[1]).click();
    expect(onTrust).toHaveBeenCalledWith(9);
    const removes = [...screen.querySelectorAll<HTMLElement>(".remove-domain")];
    expect(removes).toHaveLength(2);
    removes[0]?.click();
    removes[1]?.click();
    expect(onRemove.mock.calls).toEqual([[4], [9]]);
  });

  it("renders a host holding an HTML tag as text, not markup", () => {
    const screen = renderSettingsAllowlist(
      {
        trusted: [{ id: 1, host: "<img src=x>bad.example", tier: 1 }],
        pending: [],
      },
      EMPTY_QUIZ_SOURCE_ADD,
      { onRemove: vi.fn() },
    );
    expect(screen.querySelector("img")).toBeNull();
    expect(allText(screen)).toContain("<img src=x>bad.example");
  });
});

describe("back button", () => {
  it("renders nothing without a handler and calls onBack once on click", () => {
    const none = mountPreact(BackButton, { label: "Back", onBack: undefined });
    expect(none.querySelector("button, wa-button")).toBeNull();

    const onBack = vi.fn();
    const screen = mountPreact(BackButton, { label: "Back", onBack });
    buttonNamed(screen, "Back").click();
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe("ignored list", () => {
  it("shows the empty line when nothing is ignored", () => {
    const screen = renderIgnoredList(
      { rows: [] },
      { onRestore: vi.fn(), onUndo: vi.fn() },
    );
    expect(allText(screen)).toContain(TEXT_IGNORED_LIST[2]);
    expect(allText(screen)).toContain(TEXT_IGNORED_LIST[1]);
  });

  it("restores a row and shows Restored. with Undo for that concept", () => {
    const onRestore = vi.fn();
    const onUndo = vi.fn();
    const row = { conceptId: 4, label: "decimals" };
    const screen = renderIgnoredList({ rows: [row] }, { onRestore, onUndo });
    buttonLabelled(screen, TEXT_IGNORED_LIST[3]).click();
    expect(onRestore).toHaveBeenCalledWith(4);

    const after = renderIgnoredList(
      { rows: [], restored: row },
      { onRestore, onUndo },
    );
    expect(allText(after)).toContain(`${TEXT_IGNORED_LIST[7]} decimals`);
    buttonNamed(after, "Undo").click();
    expect(onUndo).toHaveBeenCalledWith(4);
  });

  it("a click on the wa-button Restore of a row calls onRestore with its concept id", () => {
    const onRestore = vi.fn();
    const row = { conceptId: 9, label: "fractions" };
    const screen = renderIgnoredList(
      { rows: [row] },
      { onRestore, onUndo: vi.fn() },
    );
    const restore = screen.querySelector<HTMLElement>(
      "li.ignored-row wa-button.restore",
    );
    if (restore === null)
      throw new Error("no wa-button.restore in the ignored row");
    restore.click();
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith(9);
  });

  it("gives every row a Restore icon button named Restore that restores that row", () => {
    const onRestore = vi.fn();
    const screen = renderIgnoredList(
      {
        rows: [
          { conceptId: 4, label: "decimals" },
          { conceptId: 9, label: "fractions" },
        ],
      },
      { onRestore, onUndo: vi.fn() },
    );
    expect(
      screen.querySelectorAll("li.ignored-row wa-button.restore"),
    ).toHaveLength(2);
    buttonLabelled(screen, TEXT_IGNORED_LIST[3]).click();
    expect(onRestore).toHaveBeenCalledWith(4);
  });

  it("reaches the core client: Restore unignores, Undo ignores again", async () => {
    const client = {
      ignoreConcept: vi.fn().mockResolvedValue(undefined),
      unignoreConcept: vi.fn().mockResolvedValue(undefined),
    };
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
    const client = {
      ignoreConcept: vi.fn(),
      unignoreConcept: vi.fn().mockRejectedValue(new Error("down")),
    };
    const onChanged = vi.fn();
    await expect(
      ignoredClientHandlers(client, onChanged).onRestore(4),
    ).rejects.toThrow("down");
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("keeps the row when the Restore handler rejects, without an unhandled rejection", async () => {
    const onRestore = vi.fn().mockRejectedValue(new Error("down"));
    const row = { conceptId: 4, label: "decimals" };
    const screen = renderIgnoredList(
      { rows: [row] },
      { onRestore, onUndo: vi.fn() },
    );
    buttonLabelled(screen, TEXT_IGNORED_LIST[3]).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onRestore).toHaveBeenCalledWith(4);
    expect(allText(screen)).toContain("decimals");
    expect(allText(screen)).not.toContain(TEXT_IGNORED_LIST[7]);
  });

  it("shows the restore-failed line and keeps the row when the client rejects", async () => {
    const client = {
      ignoreConcept: vi.fn(),
      unignoreConcept: vi.fn().mockRejectedValue(new Error("down")),
    };
    const row = { conceptId: 4, label: "decimals" };
    const screen = renderIgnoredList(
      { rows: [row] },
      ignoredClientHandlers(client, vi.fn()),
    );
    buttonLabelled(screen, TEXT_IGNORED_LIST[3]).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.unignoreConcept).toHaveBeenCalledWith(4);
    expect(allText(screen)).toContain(TEXT_IGNORED_LIST[8]);
    expect(allText(screen)).toContain("decimals");
    expect(allText(screen)).not.toContain(TEXT_IGNORED_LIST[7]);
  });

  it("keeps the Restored line when the Undo handler rejects, without an unhandled rejection", async () => {
    const onUndo = vi.fn().mockRejectedValue(new Error("down"));
    const row = { conceptId: 4, label: "decimals" };
    const screen = renderIgnoredList(
      { rows: [], restored: row },
      { onRestore: vi.fn(), onUndo },
    );
    buttonNamed(screen, TEXT_PIN[6]).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onUndo).toHaveBeenCalledWith(4);
    expect(allText(screen)).toContain(`${TEXT_IGNORED_LIST[7]} decimals`);
  });

  it("logs a failing redraw after a successful core call instead of failing the Restore", async () => {
    const client = {
      ignoreConcept: vi.fn(),
      unignoreConcept: vi.fn().mockResolvedValue(undefined),
    };
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const onChanged = vi.fn().mockImplementation(() => {
      throw new Error("redraw");
    });
    try {
      await expect(
        ignoredClientHandlers(client, onChanged).onRestore(4),
      ).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
    }
  });

  it("shows Back only with a handler", () => {
    const onBack = vi.fn();
    const screen = renderIgnoredList(
      { rows: [] },
      { onRestore: vi.fn(), onUndo: vi.fn(), onBack },
    );
    buttonNamed(screen, TEXT_IGNORED_LIST[4]).click();
    expect(onBack).toHaveBeenCalledOnce();
    const bare = renderIgnoredList(
      { rows: [] },
      { onRestore: vi.fn(), onUndo: vi.fn() },
    );
    expect(bare.querySelector(".back")).toBeNull();
  });
});

/** In-memory storage area: the settings store reads and writes through get, set and remove. */
function memoryArea(
  initial: Record<string, unknown>,
): StorageArea & { items: Record<string, unknown> } {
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
  return {
    session: { baseUrl: "https://kata.example" },
    status: { kind: "idle" },
  };
}

/** Lets Preact apply the state changes of the last event. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Types text into a field and waits for the redraw. */
async function typeInto(field: HTMLInputElement | null, value: string): Promise<void> {
  if (field === null) throw new Error("no field to type into");
  field.value = value;
  field.dispatchEvent(new Event("input"));
  await flush();
}

/** Use page saves as mocks; each returns nothing. */
function usageActions(): Record<keyof UsageActions, ReturnType<typeof vi.fn>> {
  return {
    onSaveLimit: vi.fn(),
    onSavePrice: vi.fn(),
    onRemovePrice: vi.fn(),
    onSaveParts: vi.fn(),
  };
}

function usageProps(overrides: Partial<UsageProps> = {}): UsageProps {
  return { limitUsd: null, prices: {}, rescanAutoParts: 5, usedModels: [], ...overrides };
}

function pricedHandlers(area: ReturnType<typeof memoryArea>, state: PanelState) {
  return settingsPageHandlers({
    area,
    state,
    draw: vi.fn(),
    disconnect: vi.fn(),
    requestCurrentSite: vi.fn(),
    addCurrentSite: vi.fn(),
  });
}

describe("use and limits page", () => {
  it("opens the use page through the panel handlers with the stored values", async () => {
    const area = memoryArea({
      "kata.monthLimitUsd": 5,
      "kata.modelPrices": { "claude-haiku-5-5": { input: 1, output: 2 } },
      "kata.rescanAutoParts": 7,
    });
    const state = panelState();
    const handlers = pricedHandlers(area, state);
    const panel = buildPanelHandlers({
      api: { runtime: { sendMessage: vi.fn() } },
      state,
      tokens: {},
      draw: vi.fn(),
      send: vi.fn(),
      examMode: { handlers: {}, loadExamMode: () => Promise.resolve(), endInFlight: () => false },
      settingsPages: handlers,
    });
    await panel.onOpenSettingsPage("usage");
    expect(state.settingsPage).toBe("usage");
    expect(state.settings?.usage).toEqual({
      limitUsd: 5,
      prices: { "claude-haiku-5-5": { input: 1, output: 2 } },
      rescanAutoParts: 7,
    });
    const screen = renderSettingsView(state, { settingsPages: handlers });
    expect(screen.querySelector<HTMLInputElement>(".limit-input")?.value).toBe("5");
    expect(screen.querySelector<HTMLInputElement>(".parts-input")?.value).toBe("7");
  });

  it("saves and clears the limit", async () => {
    const actions = usageActions();
    const screen = renderSettingsUsage(usageProps(), actions, undefined);
    await typeInto(screen.querySelector<HTMLInputElement>(".limit-input") ?? null, "12.5");
    screen.querySelector<HTMLElement>(".save-limit")?.click();
    expect(actions.onSaveLimit).toHaveBeenLastCalledWith(12.5);
    await typeInto(screen.querySelector<HTMLInputElement>(".limit-input") ?? null, "");
    screen.querySelector<HTMLElement>(".save-limit")?.click();
    expect(actions.onSaveLimit).toHaveBeenLastCalledWith(null);
  });

  it("keeps a bad value on screen and saves nothing", async () => {
    const actions = usageActions();
    const screen = renderSettingsUsage(usageProps(), actions, undefined);
    await typeInto(screen.querySelector<HTMLInputElement>(".limit-input") ?? null, "abc");
    screen.querySelector<HTMLElement>(".save-limit")?.click();
    await flush();
    expect(actions.onSaveLimit).not.toHaveBeenCalled();
    expect(screen.querySelector(".usage-limit .field-error")?.textContent).toBe(TEXT_USAGE_BODY.errLimit);
    expect(screen.querySelector<HTMLInputElement>(".limit-input")?.value).toBe("abc");
    await typeInto(screen.querySelector<HTMLInputElement>(".parts-input") ?? null, "25");
    screen.querySelector<HTMLElement>(".save-parts")?.click();
    await flush();
    expect(actions.onSaveParts).not.toHaveBeenCalled();
    expect(screen.querySelector(".usage-parts .field-error")?.textContent).toBe(TEXT_USAGE_BODY.errParts);
  });

  it("saves the number of automatic parts", () => {
    const actions = usageActions();
    const screen = renderSettingsUsage(usageProps(), actions, undefined);
    screen.querySelector<HTMLElement>(".save-parts")?.click();
    expect(actions.onSaveParts).toHaveBeenLastCalledWith(5);
    expect(parseParts("0")).toEqual({ ok: true, value: 0 });
    expect(parseParts("20")).toEqual({ ok: true, value: 20 });
    expect(parseParts("21").ok).toBe(false);
    expect(parseParts("2.5").ok).toBe(false);
  });

  it("an edited price can be removed", async () => {
    const area = memoryArea({ "kata.modelPrices": { "claude-haiku-5-5": { input: 1, output: 2 } } });
    const state = panelState();
    const handlers = pricedHandlers(area, state);
    await handlers.open("usage");
    const screen = renderSettingsView(state, { settingsPages: handlers });
    const row = screen.querySelector<HTMLElement>('li.price-row[data-model="claude-haiku-5-5"]');
    expect(row?.querySelector(".price-status")?.textContent).toBe(TEXT_USAGE_BODY.yours);
    row?.querySelector<HTMLElement>(".remove-price")?.click();
    await flush();
    expect(area.items["kata.modelPrices"]).toEqual({});
    const after = renderSettingsView(state, { settingsPages: handlers });
    expect(after.querySelector('li.price-row[data-model="claude-haiku-5-5"] .price-status')?.textContent).toBe(
      TEXT_USAGE_BODY.shipped,
    );
  });

  it("lists a used model without a price", () => {
    const screen = renderSettingsUsage(usageProps({ usedModels: ["claude-new-1"] }), usageActions(), undefined);
    const row = screen.querySelector<HTMLElement>('li.price-row[data-model="claude-new-1"]');
    expect(row?.querySelector(".price-status")?.textContent).toBe(TEXT_USAGE_BODY.unpriced);
    expect(screen.querySelector('li.price-row[data-model="claude-haiku-5-5"]')).not.toBeNull();
  });
});

describe("settings page handlers", () => {
  it("loads the stored sites on open and shows the empty list when none are stored", async () => {
    const state = panelState();
    const draw = vi.fn();
    const handlers = settingsPageHandlers({
      area: memoryArea({}),
      state,
      draw,
      disconnect: vi.fn(),
      requestCurrentSite: vi.fn(),
      addCurrentSite: vi.fn(),
    });
    await handlers.open("sites");
    expect(state.settingsPage).toBe("sites");
    expect(state.settings).toEqual({
      sites: [],
      jokesEnabled: true,
      jokeIntervalHours: 2,
      theme: "system",
      usage: { limitUsd: null, prices: {}, rescanAutoParts: 5 },
    });
    expect(draw).toHaveBeenCalled();
  });

  it("removes one site on a press and writes the store", async () => {
    const area = memoryArea({
      "kata.autoScanSites": ["https://a.example", "https://b.example"],
    });
    const state = panelState();
    const handlers = settingsPageHandlers({
      area,
      state,
      draw: vi.fn(),
      disconnect: vi.fn(),
      requestCurrentSite: vi.fn(),
      addCurrentSite: vi.fn(),
    });
    await handlers.open("sites");
    expect(state.settings?.sites).toEqual([
      "https://a.example",
      "https://b.example",
    ]);
    await handlers.onRemoveSite("https://a.example");
    expect(area.items["kata.autoScanSites"]).toEqual(["https://b.example"]);
    expect(state.settings?.sites).toEqual(["https://b.example"]);
  });

  it("adds the active tab's site through the panel and reloads the list", async () => {
    const area = memoryArea({});
    const state = panelState();
    const draw = vi.fn();
    const addCurrentSite = vi.fn(() => {
      area.items["kata.autoScanSites"] = ["https://c.example"];
      return Promise.resolve();
    });
    const requestCurrentSite = vi.fn(() =>
      Promise.resolve("https://c.example"),
    );
    const handlers = settingsPageHandlers({
      area,
      state,
      draw,
      disconnect: vi.fn(),
      requestCurrentSite,
      addCurrentSite,
    });
    await handlers.open("sites");
    await handlers.onAddSite();
    expect(addCurrentSite).toHaveBeenCalledOnce();
    expect(addCurrentSite).toHaveBeenCalledWith("https://c.example");
    expect(state.settings?.sites).toEqual(["https://c.example"]);
    expect(draw).toHaveBeenCalled();
  });

  it("asks for the site's permission before adding it, and adds nothing when the grant is denied", async () => {
    const area = memoryArea({});
    const state = panelState();
    const order: string[] = [];
    const requestCurrentSite = vi.fn(() => {
      order.push("request");
      return Promise.reject(
        new Error(
          "Permission to read this site was refused; it was not added.",
        ),
      );
    });
    const addCurrentSite = vi.fn(() => {
      order.push("add");
      return Promise.resolve();
    });
    const handlers = settingsPageHandlers({
      area,
      state,
      draw: vi.fn(),
      disconnect: vi.fn(),
      requestCurrentSite,
      addCurrentSite,
    });
    await handlers.open("sites");
    await handlers.onAddSite();
    expect(order).toEqual(["request"]);
    expect(state.sitesError).toBe(
      "Permission to read this site was refused; it was not added.",
    );
    expect(state.settings?.sites).toEqual([]);
  });

  it("keeps the refusal reason in the panel state and redraws when an add is refused", async () => {
    const area = memoryArea({});
    const state = panelState();
    const draw = vi.fn();
    const addCurrentSite = vi.fn(() =>
      Promise.reject(new Error("page has no usable URL")),
    );
    const handlers = settingsPageHandlers({
      area,
      state,
      draw,
      disconnect: vi.fn(),
      requestCurrentSite: vi.fn(),
      addCurrentSite,
    });
    await handlers.open("sites");
    await expect(handlers.onAddSite()).resolves.toBeUndefined();
    expect(state.sitesError).toBe("page has no usable URL");
    expect(state.settings?.sites).toEqual([]);
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("writes the joke switch and the theme through the store", async () => {
    const area = memoryArea({});
    const state = panelState();
    const handlers = settingsPageHandlers({
      area,
      state,
      draw: vi.fn(),
      disconnect: vi.fn(),
      requestCurrentSite: vi.fn(),
      addCurrentSite: vi.fn(),
    });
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
    const handlers = settingsPageHandlers({
      area: memoryArea({}),
      state,
      draw: vi.fn(),
      disconnect,
      requestCurrentSite: vi.fn(),
      addCurrentSite: vi.fn(),
    });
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
    const handlers = settingsPageHandlers({
      area: memoryArea({}),
      state,
      draw: vi.fn(),
      disconnect,
      requestCurrentSite: vi.fn(),
      addCurrentSite: vi.fn(),
    });
    handlers.onSignOutOpen();
    await handlers.onSignOutConfirm();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(state.signOutConfirm).toBeNull();
  });

  it("confirm marks the sign-out failed when the session survives", async () => {
    const state = panelState();
    const handlers = settingsPageHandlers({
      area: memoryArea({}),
      state,
      draw: vi.fn(),
      disconnect: vi.fn(),
      requestCurrentSite: vi.fn(),
      addCurrentSite: vi.fn(),
    });
    handlers.onSignOutOpen();
    await handlers.onSignOutConfirm();
    expect(state.signOutConfirm).toEqual({ failed: true });
  });

  it("back from a page clears the page and the confirm", () => {
    const state = panelState();
    state.settingsPage = "connection";
    const handlers = settingsPageHandlers({
      area: memoryArea({}),
      state,
      draw: vi.fn(),
      disconnect: vi.fn(),
      requestCurrentSite: vi.fn(),
      addCurrentSite: vi.fn(),
    });
    handlers.onSignOutOpen();
    handlers.onBack();
    expect(state.settingsPage).toBeNull();
    expect(state.signOutConfirm).toBeNull();
  });
});

describe("requestActiveSite", () => {
  const fakeApi = (url: string | undefined, granted: boolean) => {
    const request = vi.fn((_request: { origins: string[] }) =>
      Promise.resolve(granted),
    );
    const api = {
      permissions: {
        request,
        remove: vi.fn(),
        onRemoved: { addListener: vi.fn() },
      },
      tabs: {
        query: vi.fn(() => Promise.resolve(url === undefined ? [] : [{ url }])),
      },
    } satisfies SiteGrantApi;
    return { api, request };
  };

  it("requests the active tab's web origin and resolves with that origin when granted", async () => {
    const { api, request } = fakeApi("https://news.example/story?id=1", true);
    await expect(requestActiveSite(api)).resolves.toBe("https://news.example");
    expect(request).toHaveBeenCalledWith({
      origins: ["https://news.example/*"],
    });
  });

  it("requests a host pattern without the port and still returns the origin with the port", async () => {
    const { api, request } = fakeApi("http://localhost:3000/lesson", true);
    await expect(requestActiveSite(api)).resolves.toBe("http://localhost:3000");
    expect(request).toHaveBeenCalledWith({ origins: ["http://localhost/*"] });
  });

  it("refuses with the reason when the grant is denied", async () => {
    const { api } = fakeApi("https://news.example/", false);
    await expect(requestActiveSite(api)).rejects.toThrow(
      "Permission to read this site was refused; it was not added.",
    );
  });

  it("refuses a page with no web origin without asking the browser", async () => {
    const { api, request } = fakeApi("chrome://settings/", true);
    await expect(requestActiveSite(api)).rejects.toThrow(refusalText("browser_page"));
    expect(request).not.toHaveBeenCalled();
  });
});
