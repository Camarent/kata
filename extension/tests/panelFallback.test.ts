import { describe, expect, it, vi } from "vitest";
import type { PanelTab, SessionArea } from "../src/messages";
import {
  openFallbackPanel,
  PANEL_PAGE,
  type FallbackApi,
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
});
