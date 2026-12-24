import type { StorageArea } from "./tokenStore";

/** The most pages the store keeps; a new page past this drops the page scanned longest ago. */
export const SCANNED_PAGES_LIMIT = 500;

/** The storage key of the scanned-page list. */
const SCANNED_PAGES_KEY = "scannedPages";

/**
 * What a finished scan of one page left out, by block id (the block's content hash): blocks the classifier
 * rejected, blocks it never saw, and blocks whose extract found no concepts.
 */
export interface ScannedPageMemory {
  rejected: string[];
  unseen: string[];
  empty: string[];
}

/** The scanned-page store a scan reads and writes; `clear` empties it at sign-out. */
export interface ScannedPageStore {
  read(pageKey: string): Promise<ScannedPageMemory | null>;
  write(pageKey: string, memory: ScannedPageMemory): Promise<void>;
  clear(): Promise<void>;
}

interface ScannedPageEntry extends ScannedPageMemory {
  pageKey: string;
}

function isStringList(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

/** True when a stored item has the entry shape; anything else in the list is dropped on read. */
function isEntry(value: unknown): value is ScannedPageEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    "pageKey" in value &&
    typeof value.pageKey === "string" &&
    "rejected" in value &&
    isStringList(value.rejected) &&
    "unseen" in value &&
    isStringList(value.unseen) &&
    "empty" in value &&
    isStringList(value.empty)
  );
}

/** The scanned-page store kept in `area`, oldest page first; a write moves its page to the newest place. */
export function createScannedPageStore(area: StorageArea): ScannedPageStore {
  // Writes and clears run one after another: each read-modify-write of the list waits for the previous one,
  // so two pages finishing together cannot drop each other's entry.
  let queue: Promise<void> = Promise.resolve();
  const serialized = (task: () => Promise<void>): Promise<void> => {
    const next = queue.then(task);
    queue = next.catch(() => undefined);
    return next;
  };

  const loadEntries = async (): Promise<ScannedPageEntry[]> => {
    const stored = await area.get(SCANNED_PAGES_KEY);
    const list: unknown = stored[SCANNED_PAGES_KEY];
    return Array.isArray(list) ? list.filter(isEntry) : [];
  };

  return {
    async read(pageKey) {
      const entry = (await loadEntries()).find(
        (item) => item.pageKey === pageKey,
      );
      if (entry === undefined) return null;
      return {
        rejected: entry.rejected,
        unseen: entry.unseen,
        empty: entry.empty,
      };
    },

    write(pageKey, memory) {
      return serialized(async () => {
        const others = (await loadEntries()).filter(
          (item) => item.pageKey !== pageKey,
        );
        const entries = [...others, { pageKey, ...memory }].slice(
          -SCANNED_PAGES_LIMIT,
        );
        await area.set({ [SCANNED_PAGES_KEY]: entries });
      });
    },

    clear() {
      return serialized(() => area.remove(SCANNED_PAGES_KEY));
    },
  };
}
