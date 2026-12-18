import { describe, expect, it, vi } from "vitest";
import type { PanelTab, SessionArea } from "../src/messages";
import {
  openFallbackPanel,
  PANEL_PAGE,
  userTab,
  type FallbackApi,
  type UserTabApi,
} from "../src/panelFallback";

const PANEL_ORIGIN = "moz-extension://kata/";
const RECORDS_KEY = "panelFallback";

/** Fake session storage: a plain map behind the get and set calls the module makes. */
function fakeSession(): SessionArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: vi.fn(async (key: string) =>
      key in data ? { [key]: data[key] } : {},
    ),
    set: vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(data, items);
    }),
  };
}

/**
 * Fake browser tabs: create hands out the next tab id; update focuses a tab that exists. Every tab id in
 * `openTabIds` counts as open; a focus call on any other id rejects, as it does for a closed tab.
 */
function fakeApi(options: { withPanelUrl?: boolean } = {}) {
  let nextTabId = 100;
  const openTabIds = new Set<number>();
  const create = vi.fn(
    async (properties: {
      url: string;
      windowId?: number;
    }): Promise<PanelTab> => {
      nextTabId += 1;
      openTabIds.add(nextTabId);
      return { id: nextTabId, url: properties.url };
    },
  );
  const update = vi.fn(
    async (tabId: number, _properties: { active: boolean }) => {
      if (!openTabIds.has(tabId)) throw new Error("No tab with id");
      return undefined;
    },
  );
  /** Marks a tab as closed by the user: a later focus call on its id rejects. */
  const closeTab = (tabId: number) => {
    openTabIds.delete(tabId);
  };
  const session = fakeSession();
  // The runtime fake only answers getURL: the fallback needs the panel page URL, nothing else.
  const runtime =
    options.withPanelUrl === false
      ? {}
      : { getURL: (path: string) => `${PANEL_ORIGIN}${path}` };
  const api: FallbackApi = {
    // tabs.query is never called by openFallbackPanel; it exists only to satisfy the UserTabApi type.
    tabs: {
      query: vi.fn(async () => []),
      create,
      update,
    },
    storage: { session },
    runtime,
  };
  return { api, create, update, session, closeTab };
}

/** The records last written to session storage, keyed by window id. */
function storedRecords(session: {
  data: Record<string, unknown>;
}): Record<string, unknown> {
  return session.data[RECORDS_KEY] as Record<string, unknown>;
}

describe("openFallbackPanel", () => {
  it("a first open in a window creates one panel tab in that window and stores it as the window's record", async () => {
    const { api, create, session } = fakeApi();
    await openFallbackPanel(api, 4, 7);
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith({
      url: `${PANEL_ORIGIN}${PANEL_PAGE}`,
      windowId: 4,
    });
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 101, sourceTabId: 7 },
    });
  });

  it("a second open in the same window focuses the one panel tab and stores the new source tab", async () => {
    const { api, create, update, session } = fakeApi();
    await openFallbackPanel(api, 4, 7);
    await openFallbackPanel(api, 4, 8);
    expect(create).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(101, { active: true });
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 101, sourceTabId: 8 },
    });
  });

  it("an open in another window creates that window its own panel tab and keeps the first window's record", async () => {
    const { api, create, session } = fakeApi();
    await openFallbackPanel(api, 4, 7);
    await openFallbackPanel(api, 5, 9);
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenLastCalledWith({
      url: `${PANEL_ORIGIN}${PANEL_PAGE}`,
      windowId: 5,
    });
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 101, sourceTabId: 7 },
      "5": { panelTabId: 102, sourceTabId: 9 },
    });
  });

  it("a later open in the second window focuses that window's tab, not the first window's", async () => {
    const { api, update } = fakeApi();
    await openFallbackPanel(api, 4, 7);
    await openFallbackPanel(api, 5, 9);
    await openFallbackPanel(api, 5, 10);
    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(102, { active: true });
  });

  it("a card click after the user closed the panel tab opens a new tab and replaces the window's record", async () => {
    const { api, create, update, session, closeTab } = fakeApi();
    await openFallbackPanel(api, 4, 7);
    closeTab(101);
    await openFallbackPanel(api, 4, 8);
    expect(update).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(101, { active: true });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenLastCalledWith({
      url: `${PANEL_ORIGIN}${PANEL_PAGE}`,
      windowId: 4,
    });
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 102, sourceTabId: 8 },
    });
  });

  it("when the browser has no panel URL, nothing opens and nothing is stored", async () => {
    const { api, create, session } = fakeApi({ withPanelUrl: false });
    await openFallbackPanel(api, 4, 7);
    expect(create).not.toHaveBeenCalled();
    expect(session.set).not.toHaveBeenCalled();
  });

  it("a stored record with an invalid panel tab id is dropped: the window opens a new tab", async () => {
    const { api, create, update, session } = fakeApi();
    session.data[RECORDS_KEY] = { "4": { panelTabId: "101", sourceTabId: 7 } };
    await openFallbackPanel(api, 4, 8);
    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 101, sourceTabId: 8 },
    });
  });

  it("a stored record with a string source tab id is dropped: the window opens a new tab", async () => {
    const { api, create, update, session } = fakeApi();
    session.data[RECORDS_KEY] = { "4": { panelTabId: 101, sourceTabId: "7" } };
    await openFallbackPanel(api, 4, 8);
    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 101, sourceTabId: 8 },
    });
  });

  it("a stored record without a source tab id key is dropped: the window opens a new tab", async () => {
    const { api, create, update, session } = fakeApi();
    session.data[RECORDS_KEY] = { "4": { panelTabId: 101 } };
    await openFallbackPanel(api, 4, 8);
    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 101, sourceTabId: 8 },
    });
  });

  it("a null stored record set is dropped: the window opens a new tab", async () => {
    const { api, create, update, session } = fakeApi();
    session.data[RECORDS_KEY] = null;
    await openFallbackPanel(api, 4, 8);
    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledOnce();
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 101, sourceTabId: 8 },
    });
  });

  it("a window with a record but no tabs.update opens a new tab and replaces the record", async () => {
    const { api, create, session } = fakeApi();
    await openFallbackPanel(api, 4, 7);
    const withoutUpdate: FallbackApi = {
      ...api,
      tabs: { query: api.tabs.query, create: api.tabs.create },
    };
    await openFallbackPanel(withoutUpdate, 4, 8);
    expect(create).toHaveBeenCalledTimes(2);
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 102, sourceTabId: 8 },
    });
  });

  it("a create that returns no tab id stores no record", async () => {
    const create = vi.fn(
      async (_properties: {
        url: string;
        windowId?: number;
      }): Promise<PanelTab | undefined> => undefined,
    );
    const session = fakeSession();
    const api: FallbackApi = {
      tabs: { query: vi.fn(async () => []), create },
      storage: { session },
      runtime: { getURL: (path: string) => `${PANEL_ORIGIN}${path}` },
    };
    await openFallbackPanel(api, 4, 7);
    expect(create).toHaveBeenCalledOnce();
    expect(session.set).not.toHaveBeenCalled();
  });

  it("without a session area the record stays in memory: a second open in the window focuses the same tab", async () => {
    const create = vi.fn(
      async (_properties: {
        url: string;
        windowId?: number;
      }): Promise<PanelTab | undefined> => ({ id: 201 }),
    );
    const update = vi.fn(
      async (_tabId: number, _properties: { active: boolean }) => undefined,
    );
    const api: FallbackApi = {
      tabs: { query: vi.fn(async () => []), create, update },
      runtime: { getURL: (path: string) => `${PANEL_ORIGIN}${path}` },
    };
    await openFallbackPanel(api, 4, 7);
    await openFallbackPanel(api, 4, 8);
    expect(create).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(201, { active: true });
  });

  it("two opens that start together run one after the other: one panel tab is created", async () => {
    const { api, create, update } = fakeApi();
    await Promise.all([
      openFallbackPanel(api, 4, 7),
      openFallbackPanel(api, 4, 8),
    ]);
    expect(create).toHaveBeenCalledOnce();
    expect(update).toHaveBeenCalledWith(101, { active: true });
  });

  it("a failed open does not block the next open in the queue", async () => {
    const { api, create, session } = fakeApi();
    create.mockRejectedValueOnce(new Error("no window"));
    await expect(openFallbackPanel(api, 4, 7)).rejects.toThrow("no window");
    await openFallbackPanel(api, 4, 8);
    expect(create).toHaveBeenCalledTimes(2);
    expect(storedRecords(session)).toEqual({
      "4": { panelTabId: 101, sourceTabId: 8 },
    });
  });
});

/** A browser API for userTab: the active tabs, the stored records and an optional tabs.get. */
function userApi(
  active: PanelTab[],
  options: {
    records?: Record<string, unknown>;
    get?: (tabId: number) => Promise<PanelTab>;
    withPanelUrl?: boolean;
  } = {},
): UserTabApi {
  const session = fakeSession();
  if (options.records !== undefined) session.data[RECORDS_KEY] = options.records;
  return {
    tabs: {
      query: vi.fn(async () => active),
      ...(options.get === undefined ? {} : { get: options.get }),
    },
    storage: { session },
    runtime:
      options.withPanelUrl === false
        ? {}
        : { getURL: (path: string) => `${PANEL_ORIGIN}${path}` },
  };
}

const PANEL_TAB_URL = `${PANEL_ORIGIN}${PANEL_PAGE}`;
const SOURCE_URL = "https://example.org/";

describe("userTab", () => {
  it("returns undefined when the browser reports no active tab", async () => {
    expect(await userTab(userApi([]))).toBeUndefined();
  });

  it("returns the active tab when it is not a fallback panel tab", async () => {
    const page: PanelTab = { id: 7, url: SOURCE_URL };
    const api = userApi([page], {
      records: { "4": { panelTabId: 101, sourceTabId: 3 } },
    });
    expect(await userTab(api)).toEqual(page);
  });

  it("returns the active tab when the fallback panel tab has navigated away from the panel page", async () => {
    const moved: PanelTab = { id: 101, url: SOURCE_URL };
    const api = userApi([moved], {
      records: { "4": { panelTabId: 101, sourceTabId: 7 } },
    });
    expect(await userTab(api)).toEqual(moved);
  });

  it("returns undefined when the fallback panel tab has no source tab", async () => {
    const panel: PanelTab = { id: 101, url: PANEL_TAB_URL };
    const api = userApi([panel], {
      records: { "4": { panelTabId: 101, sourceTabId: null } },
      get: vi.fn(async (tabId: number): Promise<PanelTab> => ({ id: tabId })),
    });
    expect(await userTab(api)).toBeUndefined();
  });

  it("returns undefined when the browser cannot read a tab by id", async () => {
    const panel: PanelTab = { id: 101, url: PANEL_TAB_URL };
    const api = userApi([panel], {
      records: { "4": { panelTabId: 101, sourceTabId: 7 } },
    });
    expect(await userTab(api)).toBeUndefined();
  });

  it("returns the source tab the panel was opened from", async () => {
    const panel: PanelTab = { id: 101, url: PANEL_TAB_URL };
    const source: PanelTab = { id: 7, url: SOURCE_URL };
    const get = vi.fn(async (_tabId: number): Promise<PanelTab> => source);
    const api = userApi([panel], {
      records: { "4": { panelTabId: 101, sourceTabId: 7 } },
      get,
    });
    expect(await userTab(api)).toEqual(source);
    expect(get).toHaveBeenCalledWith(7);
  });

  it("returns undefined when the source tab is gone", async () => {
    const panel: PanelTab = { id: 101, url: PANEL_TAB_URL };
    const api = userApi([panel], {
      records: { "4": { panelTabId: 101, sourceTabId: 7 } },
      get: async (_tabId: number): Promise<PanelTab> => {
        throw new Error("No tab with id");
      },
    });
    expect(await userTab(api)).toBeUndefined();
  });

  it("returns undefined when the source tab is the panel tab itself", async () => {
    const panel: PanelTab = { id: 101, url: PANEL_TAB_URL };
    const api = userApi([panel], {
      records: { "4": { panelTabId: 101, sourceTabId: 101 } },
      get: vi.fn(async (tabId: number): Promise<PanelTab> => ({ id: tabId, url: PANEL_TAB_URL })),
    });
    expect(await userTab(api)).toBeUndefined();
  });

  it("takes a panel tab without a url for the panel page and returns its source", async () => {
    const panel: PanelTab = { id: 101 };
    const source: PanelTab = { id: 7, url: SOURCE_URL };
    const api = userApi([panel], {
      records: { "4": { panelTabId: 101, sourceTabId: 7 } },
      get: vi.fn(async (_tabId: number): Promise<PanelTab> => source),
    });
    expect(await userTab(api)).toEqual(source);
  });

  it("when the browser has no panel URL, the active tab is returned as it is", async () => {
    const panel: PanelTab = { id: 101, url: PANEL_TAB_URL };
    const api = userApi([panel], {
      records: { "4": { panelTabId: 101, sourceTabId: 7 } },
      get: vi.fn(async (_tabId: number): Promise<PanelTab> => ({ id: 7 })),
      withPanelUrl: false,
    });
    expect(await userTab(api)).toEqual(panel);
  });

  it("skips stored entries that are not records and still finds the valid one", async () => {
    const panel: PanelTab = { id: 101, url: PANEL_TAB_URL };
    const source: PanelTab = { id: 7, url: SOURCE_URL };
    const api = userApi([panel], {
      records: { "3": "junk", "4": { panelTabId: 101, sourceTabId: 7 } },
      get: vi.fn(async (_tabId: number): Promise<PanelTab> => source),
    });
    expect(await userTab(api)).toEqual(source);
  });

  it("skips a null stored entry and still finds the valid one", async () => {
    const panel: PanelTab = { id: 101, url: PANEL_TAB_URL };
    const source: PanelTab = { id: 7, url: SOURCE_URL };
    const api = userApi([panel], {
      records: { "3": null, "4": { panelTabId: 101, sourceTabId: 7 } },
      get: vi.fn(async (_tabId: number): Promise<PanelTab> => source),
    });
    expect(await userTab(api)).toEqual(source);
  });

  it("reads the record that openFallbackPanel kept in memory when there is no session area", async () => {
    const source: PanelTab = { id: 7, url: SOURCE_URL };
    const panel: PanelTab = { id: 201, url: PANEL_TAB_URL };
    const create = vi.fn(
      async (_properties: {
        url: string;
        windowId?: number;
      }): Promise<PanelTab | undefined> => panel,
    );
    const api: FallbackApi & UserTabApi = {
      tabs: {
        query: vi.fn(async () => [panel]),
        get: vi.fn(async (_tabId: number): Promise<PanelTab> => source),
        create,
      },
      runtime: { getURL: (path: string) => `${PANEL_ORIGIN}${path}` },
    };
    await openFallbackPanel(api, 4, 7);
    expect(await userTab(api)).toEqual(source);
  });
});
