import type { ChunkTarget, ScanChunkState } from "./conceptScan";
import type { StorageArea } from "./tokenStore";

/** The most pages the store keeps; a new page past this drops the page scanned longest ago. */
export const SCAN_STATE_LIMIT = 50;

/** The storage key of the scan-state list. */
const SCAN_STATE_KEY = "scanState";

/** One part (chunk) of a stored scan: its state, and the reason and code of a failed one. */
export interface ScanStatePart {
  chunkId: number;
  state: ScanChunkState;
  reason?: string;
  code?: string;
}

/**
 * What a scan of one page left to restore after a restart: the plan (target and block ids), whether the person
 * started the scan, its parts and the parts sent without asking. It holds no page text, quote or concept name.
 */
export interface ScanStateEntry {
  pageKey: string;
  target: ChunkTarget | null;
  startedByPerson: boolean;
  blockIds: string[];
  parts: ScanStatePart[];
  sentWithoutAsking: number[];
}

/** The scan-state store kept in the storage area; `clear` empties it at sign-out. */
export interface ScanStateStore {
  read(pageKey: string): Promise<ScanStateEntry | null>;
  write(entry: ScanStateEntry): Promise<void>;
  clear(): Promise<void>;
}

const PART_STATES: ReadonlyArray<ScanChunkState> = ["waiting", "running", "done", "failed", "skipped"];

function isNumberList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === "number");
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isChunkState(value: unknown): value is ScanChunkState {
  return typeof value === "string" && (PART_STATES as ReadonlyArray<string>).includes(value);
}

/** True when `value` has the shape of one stored scan part. */
export function isScanStatePart(value: unknown): value is ScanStatePart {
  if (typeof value !== "object" || value === null) return false;
  const part = value as Record<string, unknown>;
  return (
    typeof part.chunkId === "number" &&
    isChunkState(part.state) &&
    (part.reason === undefined || typeof part.reason === "string") &&
    (part.code === undefined || typeof part.code === "string")
  );
}

function isTarget(value: unknown): value is ChunkTarget {
  if (typeof value !== "object" || value === null) return false;
  const target = value as Record<string, unknown>;
  return (
    typeof target.areaId === "number" &&
    typeof target.topicId === "number" &&
    typeof target.area === "string" &&
    typeof target.topic === "string"
  );
}

/** True when a stored item has the entry shape; anything else in the list is dropped on read. */
function isEntry(value: unknown): value is ScanStateEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.pageKey === "string" &&
    (entry.target === null || isTarget(entry.target)) &&
    typeof entry.startedByPerson === "boolean" &&
    isStringList(entry.blockIds) &&
    Array.isArray(entry.parts) &&
    entry.parts.every(isScanStatePart) &&
    isNumberList(entry.sentWithoutAsking)
  );
}

function toStoredPart(part: ScanStatePart): ScanStatePart {
  return {
    chunkId: part.chunkId,
    state: part.state,
    ...(part.reason === undefined ? {} : { reason: part.reason }),
    ...(part.code === undefined ? {} : { code: part.code }),
  };
}

/** Copies only the stored fields, so a value with extra keys (page text, names) never reaches the storage. */
function toStoredEntry(entry: ScanStateEntry): ScanStateEntry {
  return {
    pageKey: entry.pageKey,
    target: entry.target === null ? null : { areaId: entry.target.areaId, topicId: entry.target.topicId, area: entry.target.area, topic: entry.target.topic },
    startedByPerson: entry.startedByPerson,
    blockIds: [...entry.blockIds],
    parts: entry.parts.map(toStoredPart),
    sentWithoutAsking: [...entry.sentWithoutAsking],
  };
}

/** The scan-state store kept in `area`, oldest page first; a write moves its page to the newest place. */
export function createScanStateStore(area: StorageArea): ScanStateStore {
  // Writes and clears run one after another, so two parts ending together cannot drop each other's entry.
  let queue: Promise<void> = Promise.resolve();
  const serialized = (task: () => Promise<void>): Promise<void> => {
    const next = queue.then(task);
    queue = next.catch(() => undefined);
    return next;
  };

  const loadEntries = async (): Promise<ScanStateEntry[]> => {
    const stored = await area.get(SCAN_STATE_KEY);
    const list: unknown = stored[SCAN_STATE_KEY];
    return Array.isArray(list) ? list.filter(isEntry) : [];
  };

  return {
    async read(pageKey) {
      const entry = (await loadEntries()).find((item) => item.pageKey === pageKey);
      return entry === undefined ? null : toStoredEntry(entry);
    },

    write(entry) {
      return serialized(async () => {
        const others = (await loadEntries()).filter((item) => item.pageKey !== entry.pageKey);
        const entries = [...others, toStoredEntry(entry)].slice(-SCAN_STATE_LIMIT);
        await area.set({ [SCAN_STATE_KEY]: entries });
      });
    },

    clear() {
      return serialized(() => area.remove(SCAN_STATE_KEY));
    },
  };
}
