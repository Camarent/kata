import { SCAN_CANCELLED } from "./config";
import type { ConceptScanError, ConceptScanResult, ScanChunkEvent } from "./conceptScan";
import { EXAM_MODE_CODE } from "./examModeGate";
import type { ChromeLike, PageRefusal } from "./messages";
import { readPage, type PageRead } from "./pageRead";
import { isSamePage, keptBlockIds, mergeScanResult, partOf, textHashOf } from "./rescanMerge";
import type { Rescanner } from "./rescan";
import { RESCAN_AUTO_PARTS_DEFAULT, SettingsStore } from "./settingsStore";
import type { TabScanRecords } from "./tabScanRecord";
import type { StorageArea, TokenStore } from "./tokenStore";
import type { Session } from "./types";

/** A concept scan result with the number of blocks the secret filter left out of it. */
export type ScanPageResult = ConceptScanResult & { secretBlocks: number };

/** The scan error of a page that cannot be read: the refusal code is its `code`, and no core request is sent. */
export function refusalError(refusal: PageRefusal): ConceptScanError {
  return { error: `page cannot be scanned: ${refusal}`, code: refusal };
}

/**
 * The rescan in progress: its tab, page key, last merged result, stop function, and the single-flight flags:
 * `running` settles when the unresolved scan ends, `pending` when a trigger arrived during that scan.
 */
export interface WatchedRescan {
  tabId: number;
  pageKey: string;
  last: ConceptScanResult;
  /** The scan the user started: its rescan reads the page as explicit, so a near-empty page is not refused. */
  explicit: boolean;
  blockIds: string[];
  /** Hash of the block texts the last scan read; a rescan of the same texts queues no job. */
  textHash: string | undefined;
  rescanner: Rescanner;
  running: Promise<void> | undefined;
  pending: boolean;
  /** Changed parts sent without asking since the scan the person started or approved. */
  sentSinceApproval: number;
  /** The chunk ids of the parts sent without asking; stored with the scan state. */
  sentChunkIds: number[];
  /** Changed parts waiting for approval; reported through `onChangedPartsWaiting` when it changes. */
  waitingParts: number;
  /**
   * A stored page restored on an origin outside the auto-scan sites: its changed parts wait, none is sent by
   * the automatic check. A yes in sendWaiting sends the waiting parts only; this flag stays set for the watch,
   * so later changes wait for a yes too, until a new watch starts.
   */
  sendsHeld: boolean;
  /** The session generation the watch was armed in; its writes stop once the session ends. */
  generation: number;
}

/** The fields that arm the rescan watch of a tab's page over a first result; the caller sets the counts the scan starts with. */
export interface ArmWatchParams {
  tabId: number;
  pageKey: string;
  first: ConceptScanResult;
  explicit: boolean;
  blockIds: string[];
  textHash: string | undefined;
  sentSinceApproval: number;
  sentChunkIds: number[];
  sendsHeld: boolean;
}

/** Runs the concept scan over the blocks of a page read from a tab and remembers their block ids and text hash. */
export type ScanBlocks = (
  session: Session,
  tabId: number,
  pageKey: string,
  page: PageRead,
  signal?: AbortSignal,
  onChunk?: (event: ScanChunkEvent) => void,
  only?: ReadonlySet<string>,
  explicit?: boolean,
) => Promise<ScanPageResult | ConceptScanError>;

export interface ChangedPartsDeps {
  api: ChromeLike;
  tokens: TokenStore;
  /** True while scans must not start (exam mode on): a pending rescan then does nothing. */
  blocked?: () => boolean;
  /** Where the rescan limit (`kata.rescanAutoParts`) is read from. */
  area?: StorageArea;
  /** Cancels of the running scans; a rescan registers its own so a Stop reaches it. */
  runningCancels: Set<() => void>;
  /** Starts the chunk report of a rescan of `tabId`, shown over the highlights of `shown`; `end` closes it. */
  reportRescan?(tabId: number, shown: ConceptScanResult): { onChunk(event: ScanChunkEvent): void; end(): void };
  /** Reports how many changed parts wait for the person's approval, each time that count changes. */
  onChangedPartsWaiting?(report: { tabId: number; pageKey: string; count: number }): void;
  records: TabScanRecords;
  watched: () => WatchedRescan | undefined;
  scanBlocks: ScanBlocks;
  /** Restores the stored scan of the active tab's page, for the send of waiting parts when nothing is watched. */
  restoreForSend(): Promise<void>;
  /** Runs the one trailing rescan a trigger set as pending while a send ran. */
  onPendingRescan(tabId: number): void;
}

/** The changed-part sends of the watched page: the automatic rescan, the approval send and their helpers. */
export interface ChangedParts {
  /** Reports the waiting count of the watched page when it differs from the last report. */
  setWaitingParts(current: WatchedRescan, count: number): void;
  /** The blocks of the page the last scan did not have: a changed text has a new block id, a moved block keeps its id. */
  changedBlockIds(current: WatchedRescan, blocks: readonly { id: string }[]): Set<string>;
  /** Extracts the changed blocks of the read page and merges them into the watched result. A failed scan keeps the last good one. */
  sendChanged(
    current: WatchedRescan,
    session: Session,
    page: PageRead,
    textHash: string,
    signal: AbortSignal,
  ): Promise<ScanPageResult | ConceptScanError>;
  /** Runs sendChanged under a cancel that Stop reaches: `onStop` runs first, then the send aborts. */
  sendWithCancel(
    current: WatchedRescan,
    session: Session,
    page: PageRead,
    textHash: string,
    onStop: () => void,
    signal?: AbortSignal,
  ): Promise<ScanPageResult | ConceptScanError>;
  /**
   * One scan of the watched page, sent without asking only while the changed parts fit in the limit left; the
   * others wait for approval. A page with the same block texts queues no job. Answers what the send returned.
   */
  scanWatched(current: WatchedRescan): Promise<ScanPageResult | ConceptScanError | undefined>;
  /**
   * Runs `job` as the one send of the watched page: a trigger during it only sets `pending`, and one trailing
   * rescan follows it (also a failed one) when the watched page is still the same.
   */
  singleFlight<T>(current: WatchedRescan, job: () => Promise<T>): Promise<T>;
  /** Reads the watched page and sends all its changed parts; the count of parts sent without asking starts again at zero. */
  sendWaiting(current: WatchedRescan, session: Session, signal?: AbortSignal): Promise<ConceptScanResult | ConceptScanError>;
  /** Sends every waiting part of the watched page. A running send ends first, so no block is sent twice. */
  scanChangedParts(session: Session, signal?: AbortSignal): Promise<ConceptScanResult | ConceptScanError>;
}

/** Builds the changed-part sends over the closure dependencies of the concept scanner. */
export function createChangedParts(deps: ChangedPartsDeps): ChangedParts {
  const { api, tokens, blocked, area, runningCancels, reportRescan, onChangedPartsWaiting, records, watched, scanBlocks, restoreForSend, onPendingRescan } = deps;

  const setWaitingParts = (current: WatchedRescan, count: number): void => {
    if (current.waitingParts === count) return;
    current.waitingParts = count;
    onChangedPartsWaiting?.({ tabId: current.tabId, pageKey: current.pageKey, count });
  };

  const changedBlockIds = (current: WatchedRescan, blocks: readonly { id: string }[]): Set<string> => {
    const lastIds = new Set(current.blockIds);
    return new Set(blocks.map((block) => block.id).filter((id) => !lastIds.has(id)));
  };

  const sendChanged = async (
    current: WatchedRescan,
    session: Session,
    page: PageRead,
    textHash: string,
    signal: AbortSignal,
  ): Promise<ScanPageResult | ConceptScanError> => {
    const changed = changedBlockIds(current, page.blocks);
    const report = reportRescan?.(current.tabId, current.last);
    let next: ScanPageResult | ConceptScanError;
    try {
      next = await scanBlocks(session, current.tabId, current.pageKey, page, signal, report?.onChunk, changed, current.explicit);
    } finally {
      report?.end();
    }
    if ("error" in next || watched() !== current) return next;
    const fresh = records.get(current.tabId)?.blockIds;
    const kept = fresh ? keptBlockIds(fresh, current.blockIds, next) : current.blockIds;
    current.last = mergeScanResult(current.last, next, kept, current.blockIds);
    current.blockIds = kept;
    current.textHash = textHash;
    // After each rescan: the merged part states go to the scan state.
    records.ensure(current.tabId).parts = current.last.chunks.map(partOf);
    await records.persistState(current.tabId, current.pageKey, current.generation).catch(() => undefined);
    return next;
  };

  const sendWithCancel = async (
    current: WatchedRescan,
    session: Session,
    page: PageRead,
    textHash: string,
    onStop: () => void,
    signal?: AbortSignal,
  ): Promise<ScanPageResult | ConceptScanError> => {
    // Registered so Stop cancels the send's jobs; an aborted send returns an error and keeps the last good result.
    const controller = new AbortController();
    const cancel = (): void => {
      onStop();
      controller.abort();
    };
    runningCancels.add(cancel);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await sendChanged(current, session, page, textHash, controller.signal);
    } finally {
      runningCancels.delete(cancel);
      signal?.removeEventListener("abort", cancel);
    }
  };

  const scanWatched = async (current: WatchedRescan): Promise<ScanPageResult | ConceptScanError | undefined> => {
    const session = await tokens.loadSession();
    if (!session) return undefined;
    // A refused page keeps the last good result: a rescan sends no core request for it.
    const read = await readPage(api, current.tabId, {
      explicit: current.explicit,
    });
    if (read.kind === "refused") return undefined;
    // A page that reports another address (in-page navigation) is not the watched page: its blocks stay out.
    if (!isSamePage(read.page.url, current.pageKey)) return undefined;
    const textHash = textHashOf(read.page.blocks.map((block) => block.text));
    if (textHash === current.textHash) {
      setWaitingParts(current, 0);
      return undefined;
    }
    const changed = changedBlockIds(current, read.page.blocks);
    const changedCount = changed.size;
    const limit = area ? await new SettingsStore(area).rescanAutoParts() : RESCAN_AUTO_PARTS_DEFAULT;
    if (current.sendsHeld || current.sentSinceApproval + changedCount > limit) {
      setWaitingParts(current, changedCount);
      return undefined;
    }
    setWaitingParts(current, 0);
    // Stop also clears `pending`: the aborted rescan must not run again and queue jobs the Stop never cancelled.
    const sent = await sendWithCancel(current, session, read.page, textHash, () => {
      current.pending = false;
    });
    // Counted only once the send lands: a failed send leaves the parts unsent, so they wait again.
    if (!("error" in sent)) {
      current.sentSinceApproval += changedCount;
      current.sentChunkIds.push(...read.page.blocks.flatMap((block, index) => (changed.has(block.id) ? [index] : [])));
      await records.persistState(current.tabId, current.pageKey, current.generation).catch(() => undefined);
    }
    return sent;
  };

  const singleFlight = async <T>(current: WatchedRescan, job: () => Promise<T>): Promise<T> => {
    let release: () => void = () => undefined;
    current.running = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      return await job();
    } finally {
      current.running = undefined;
      release();
      if (current.pending && watched() === current) {
        current.pending = false;
        onPendingRescan(current.tabId);
      }
    }
  };

  const sendWaiting = async (current: WatchedRescan, session: Session, signal?: AbortSignal): Promise<ConceptScanResult | ConceptScanError> => {
    const read = await readPage(api, current.tabId, { explicit: current.explicit });
    if (read.kind === "refused") return refusalError(read.refusal);
    if (!isSamePage(read.page.url, current.pageKey)) return { error: "page changed since the scan" };
    setWaitingParts(current, 0);
    const textHash = textHashOf(read.page.blocks.map((block) => block.text));
    const next = await sendWithCancel(current, session, read.page, textHash, () => undefined, signal);
    if ("error" in next) {
      // The send failed: the parts are still unsent, so the panel must show them as waiting again and the count stays.
      setWaitingParts(current, changedBlockIds(current, read.page.blocks).size);
      return next;
    }
    // Counted again from zero only once the approval lands, so a failed approval keeps the limit in force.
    current.sentSinceApproval = 0;
    current.sentChunkIds = [];
    await records.persistState(current.tabId, current.pageKey, current.generation).catch(() => undefined);
    if (watched() !== current) return { error: SCAN_CANCELLED, cancelled: true };
    return current.last;
  };

  const scanChangedParts = async (session: Session, signal?: AbortSignal): Promise<ConceptScanResult | ConceptScanError> => {
    const refused: ConceptScanError = { error: "exam mode is on: changed parts are not sent", code: EXAM_MODE_CODE };
    if (blocked?.()) return refused;
    let current = watched();
    if (current === undefined) {
      // After a stopped background process nothing is watched: restore the active tab's stored state first,
      // then send its waiting parts. No automatic check runs here.
      await restoreForSend();
      current = watched();
      // The restore read the exam flag: in exam mode it restored nothing.
      if (blocked?.()) return refused;
    }
    if (!current) return { error: "no scan to rescan" };
    while (current.running) await current.running;
    // A Stop, a new scan or exam mode may have arrived during the wait.
    if (signal?.aborted === true || watched() !== current) return { error: SCAN_CANCELLED, cancelled: true };
    if (blocked?.()) return refused;
    return singleFlight(current, () => sendWaiting(current, session, signal));
  };

  return { setWaitingParts, changedBlockIds, sendChanged, sendWithCancel, scanWatched, singleFlight, sendWaiting, scanChangedParts };
}
