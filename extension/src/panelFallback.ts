/**
 * The side panel fallback tab. Firefox rejects sidebarAction.open() outside a user input handler, so a
 * float-card click opens the panel page in a tab of the same window instead. One record per window keeps
 * that tab and the page the click came from. The records sit in session storage, because the Firefox
 * background page is suspended when idle; without a session area they stay in memory, per api object.
 */

import type { PanelTab, SessionArea } from "./messages";

/** The side panel page, relative to the extension root (same name as manifest.mjs PANEL_PAGE). */
export const PANEL_PAGE = "sidepanel.html";

/** Session storage key of the fallback records. */
const RECORDS_KEY = "panelFallback";

/** One window's fallback: the panel tab, and the page the click came from (null when unknown). */
export interface FallbackRecord {
  panelTabId: number;
  sourceTabId: number | null;
}

/** The part of the browser API that reads the page the user means; the side panel and background pass it. */
export interface UserTabApi {
  tabs: {
    query(query: { active: boolean; currentWindow: boolean }): Promise<PanelTab[]>;
    get?(tabId: number): Promise<PanelTab>;
  };
  storage?: { session?: SessionArea };
  runtime?: { getURL?(path: string): string };
}

/** The part of the browser API that opens and focuses the fallback tab. */
export interface FallbackApi extends UserTabApi {
  tabs: UserTabApi["tabs"] & {
    update?(tabId: number, properties: { active: boolean }): Promise<unknown>;
    create(properties: { url: string; windowId?: number }): Promise<PanelTab | undefined>;
  };
}

/** Records kept in memory for an api object that has no session area. */
const memoryRecords = new WeakMap<object, Record<string, FallbackRecord>>();

/** The last queued fallback call per api object: calls run one after another, never in parallel. */
const queues = new WeakMap<object, Promise<unknown>>();

/** True when `value` is one stored record; storage holds untrusted data, so every field is checked. */
function isFallbackRecord(value: unknown): value is FallbackRecord {
  if (typeof value !== "object" || value === null) return false;
  if (!("panelTabId" in value) || !("sourceTabId" in value)) return false;
  return (
    typeof value.panelTabId === "number" && (value.sourceTabId === null || typeof value.sourceTabId === "number")
  );
}

/** Keeps the entries of a stored value that are valid records. */
function parseRecords(raw: unknown): Record<string, FallbackRecord> {
  const records: Record<string, FallbackRecord> = {};
  if (typeof raw !== "object" || raw === null) return records;
  for (const [key, value] of Object.entries(raw)) {
    if (isFallbackRecord(value)) records[key] = value;
  }
  return records;
}

/** Reads all records of the api: from session storage, or from memory when there is no session area. */
async function readRecords(api: UserTabApi): Promise<Record<string, FallbackRecord>> {
  const session = api.storage?.session;
  if (session === undefined) return memoryRecords.get(api) ?? {};
  const stored = await session.get(RECORDS_KEY);
  return parseRecords(stored[RECORDS_KEY]);
}

/** Writes all records of the api: to session storage, or to memory when there is no session area. */
async function writeRecords(api: UserTabApi, records: Record<string, FallbackRecord>): Promise<void> {
  const session = api.storage?.session;
  if (session === undefined) {
    memoryRecords.set(api, records);
    return;
  }
  await session.set({ [RECORDS_KEY]: records });
}

/** Runs `task` after the calls queued before it for the same api object; a failed call does not block the next. */
function queued<T>(api: object, task: () => Promise<T>): Promise<T> {
  const run = (queues.get(api) ?? Promise.resolve()).then(task);
  queues.set(
    api,
    run.catch(() => undefined),
  );
  return run;
}

/**
 * Shows the side panel for windowId in the fallback tab. A window with a live record gets its tab focused
 * and the new sourceTabId stored; otherwise (no record, or the focus call rejects because the tab is gone)
 * a new panel tab opens in windowId and becomes the record. Does nothing when the browser has no panel URL.
 */
export function openFallbackPanel(api: FallbackApi, windowId: number, sourceTabId: number | null): Promise<void> {
  return queued(api, async () => {
    const records = await readRecords(api);
    const key = String(windowId);
    const existing = records[key];
    if (existing !== undefined && api.tabs.update !== undefined) {
      let focused = false;
      try {
        await api.tabs.update(existing.panelTabId, { active: true });
        focused = true;
      } catch {
        // The panel tab was closed: a new one opens below.
      }
      if (focused) {
        await writeRecords(api, { ...records, [key]: { panelTabId: existing.panelTabId, sourceTabId } });
        return;
      }
    }
    const url = api.runtime?.getURL?.(PANEL_PAGE);
    if (url === undefined) return;
    const tab = await api.tabs.create({ url, windowId });
    if (tab?.id !== undefined) {
      await writeRecords(api, { ...records, [key]: { panelTabId: tab.id, sourceTabId } });
    }
  });
}

/**
 * The page the user means for a panel action. That is the active tab of the current window, except when
 * the active tab is a fallback panel tab: then it is the page the panel was opened from, or undefined when
 * that tab is gone. Never returns the panel tab itself in the fallback case.
 */
export async function userTab(api: UserTabApi): Promise<PanelTab | undefined> {
  const [tabs, records] = await Promise.all([
    api.tabs.query({ active: true, currentWindow: true }),
    readRecords(api),
  ]);
  const active = tabs[0];
  const activeId = active?.id;
  if (activeId === undefined) return active;
  const record = Object.values(records).find((entry) => entry.panelTabId === activeId);
  if (record === undefined) return active;
  if (active?.url !== undefined && active.url !== api.runtime?.getURL?.(PANEL_PAGE)) return active;
  if (record.sourceTabId === null || api.tabs.get === undefined) return undefined;
  try {
    const source = await api.tabs.get(record.sourceTabId);
    return source.id === activeId ? undefined : source;
  } catch {
    return undefined;
  }
}
