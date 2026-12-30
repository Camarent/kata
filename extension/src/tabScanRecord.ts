import type { ChunkTarget } from "./conceptScan";
import type { ScanStateEntry, ScanStatePart, ScanStateStore } from "./scanStateStore";

/** The last scan of one tab: its page block ids, block-text hash, part states, page topic and origin. */
export interface TabScanRecord {
  blockIds: string[];
  textHash: string | undefined;
  parts: ScanStatePart[];
  target: ChunkTarget | undefined;
  explicit: boolean;
}

/** The watched page's fields the stored scan state reads. */
export interface WatchedScanState {
  tabId: number;
  pageKey: string;
  explicit: boolean;
  blockIds: string[];
  sentChunkIds: number[];
}

export interface TabScanRecordsDeps {
  scanState: ScanStateStore | undefined;
  watched: () => WatchedScanState | undefined;
  sessionGeneration: () => number;
}

/** One record per tab, replacing the per-tab maps; it also owns the scan-state write. */
export interface TabScanRecords {
  get(tabId: number): TabScanRecord | undefined;
  /** The tab's record, created empty when the tab has none. */
  ensure(tabId: number): TabScanRecord;
  /**
   * Writes the scan state of one tab's page: the plan and each part's state as the last scan of the tab
   * reported them, and the parts sent without asking while that page is watched. Without a store this
   * does nothing. A write armed under an older session generation does nothing too.
   */
  persistState(tabId: number, pageKey: string, generation: number): Promise<void>;
}

/** Builds the per-tab scan records and the scan-state write over them. */
export function createTabScanRecords(deps: TabScanRecordsDeps): TabScanRecords {
  const { scanState, watched, sessionGeneration } = deps;
  const records = new Map<number, TabScanRecord>();

  const get = (tabId: number): TabScanRecord | undefined => records.get(tabId);

  const ensure = (tabId: number): TabScanRecord => {
    let record = records.get(tabId);
    if (record === undefined) {
      record = { blockIds: [], textHash: undefined, parts: [], target: undefined, explicit: false };
      records.set(tabId, record);
    }
    return record;
  };

  const persistState = async (tabId: number, pageKey: string, generation: number): Promise<void> => {
    if (scanState === undefined || generation !== sessionGeneration()) return;
    const current = watched();
    const owned = current?.tabId === tabId && current.pageKey === pageKey ? current : undefined;
    const record = records.get(tabId);
    const target = record?.target;
    const entry: ScanStateEntry = {
      pageKey,
      target: target === undefined ? null : { ...target },
      startedByPerson: record?.explicit ?? owned?.explicit === true,
      // A watched page keeps its own block ids: a failed changed chunk keeps the id it was stored under.
      blockIds: [...(owned?.blockIds ?? record?.blockIds ?? [])],
      parts: (record?.parts ?? []).filter((part) => part !== undefined),
      sentWithoutAsking: owned === undefined ? [] : [...owned.sentChunkIds],
    };
    await scanState.write(entry);
  };

  return { get, ensure, persistState };
}
