import type { ArmWatchParams, ScanPageResult, WatchedRescan } from "./changedParts";
import type { ChromeLike } from "./messages";
import type { CoreClient } from "./coreClient";
import type { PageMarks, ScanConceptItem } from "./coreClientTypes";
import type { ChunkBlock, ChunkTarget, ConceptScanError, ConceptScanResult, ScanChunkStatus } from "./conceptScan";
import { readPage } from "./pageRead";
import { userTab } from "./panelFallback";
import { pageKeyOf, isSamePage, partOf, textHashOf } from "./rescanMerge";
import type { ScanStateEntry, ScanStatePart, ScanStateStore } from "./scanStateStore";
import { SettingsStore } from "./settingsStore";
import type { TabScanRecords } from "./tabScanRecord";
import type { StorageArea, TokenStore } from "./tokenStore";
import type { Session } from "./types";
import { webOriginOf } from "./webOrigin";

/** The reason a part stored as waiting or running gets when the scan it belonged to was interrupted. */
const INTERRUPTED_REASON = "interrupted";

/** Review states the core may report for a stored concept mark; anything else counts as new. */
const REVIEW_STATES: readonly string[] = ["known", "learning", "new"];

/** One stored page-marks block as a scan block, so a restored watch keeps the page's marks. */
export function marksBlockOf(block: PageMarks["blocks"][number]): ChunkBlock {
  return {
    blockId: block.block_hash,
    concepts: block.concepts.map(
      (concept): ScanConceptItem => ({
        word: concept.word,
        conceptId: concept.concept_id,
        label: concept.label,
        definition: concept.definition,
        state: REVIEW_STATES.includes(concept.state) ? (concept.state as ScanConceptItem["state"]) : "new",
        candidates: [],
        alsoKnownAs: concept.also_known_as.map((merge) => ({ mergeId: merge.merge_id, label: merge.label })),
      }),
    ),
  };
}

/** The page topic of the core's page marks. */
export function targetOfMarks(marks: PageMarks): ChunkTarget {
  return { areaId: marks.area_id, topicId: marks.topic_id, area: marks.area, topic: marks.topic };
}

/** The page topic the core classified `pageKey` as, for a scan stopped before any part ended; null when it has none. */
export async function classifiedTarget(client: CoreClient, pageKey: string): Promise<ChunkTarget | null> {
  const found = await client.getClassification(pageKey);
  if (found === null || typeof found.area_id !== "number") return null;
  return { areaId: found.area_id, topicId: found.topic_id, area: found.area, topic: found.topic };
}

/** The stored part as a chunk status; a part the interrupted scan never finished comes back failed. */
export function restoredChunk(part: ScanStatePart): ScanChunkStatus {
  if (part.state === "waiting" || part.state === "running") {
    return { chunkId: part.chunkId, state: "failed", reason: INTERRUPTED_REASON };
  }
  return {
    chunkId: part.chunkId,
    state: part.state,
    ...(part.reason === undefined ? {} : { reason: part.reason }),
    ...(part.code === undefined ? {} : { code: part.code }),
  };
}

/**
 * The watched result of a stored entry: its parts, and the core marks of the blocks the page still has. A page
 * with the stored blocks is unchanged: its text hash is then known, so the check sends nothing. Null when the
 * tab shows another page or no topic is known.
 */
export async function restoredPage(
  client: CoreClient,
  api: ChromeLike,
  tabId: number,
  entry: ScanStateEntry,
): Promise<{ target: ChunkTarget; last: ConceptScanResult; textHash: string | undefined } | null> {
  const read = await readPage(api, tabId, { explicit: entry.startedByPerson });
  if (read.kind === "ok" && !isSamePage(read.page.url, entry.pageKey)) return null;
  const pageBlocks = read.kind === "ok" ? read.page.blocks : [];
  const marks = await client.getPageMarks(entry.pageKey);
  const target = entry.target ?? (marks === null ? await classifiedTarget(client, entry.pageKey) : targetOfMarks(marks));
  if (target === null) return null;
  const pageBlockIds = new Set(pageBlocks.map((block) => block.id));
  const blocks = (marks?.blocks ?? [])
    .filter((block) => pageBlockIds.has(block.block_hash) && block.concepts.length > 0)
    .map(marksBlockOf);
  const unchanged = pageBlocks.length === entry.blockIds.length && pageBlocks.every((block, index) => block.id === entry.blockIds[index]);
  return {
    target,
    last: { ...target, blocks, chunks: entry.parts.map(restoredChunk), badLines: 0 },
    textHash: unchanged ? textHashOf(pageBlocks.map((block) => block.text)) : undefined,
  };
}

export interface ScanRestoreDeps {
  api: ChromeLike;
  tokens: TokenStore;
  clientFor(session: Session): CoreClient;
  /** True while scans must not start (exam mode on): a restore then restores nothing. */
  blocked?: () => boolean;
  /** Reads what `blocked` answers from storage; a restore waits for it, as a new process has not read it yet. */
  loadBlocked?: () => Promise<void>;
  scanState: ScanStateStore | undefined;
  /** Where the auto-scan site list is read from. */
  area?: StorageArea;
  /** The page keys of the scans that run now, one item per scan: their stored state is never restored. */
  scanningPages: string[];
  records: TabScanRecords;
  watched: () => WatchedRescan | undefined;
  armWatch(params: ArmWatchParams): void;
  scanWatched(current: WatchedRescan): Promise<ScanPageResult | ConceptScanError | undefined>;
  singleFlight<T>(current: WatchedRescan, job: () => Promise<T>): Promise<T>;
}

/** The stored-scan restores: the watched restore, the restore-and-check and the read-only part states. */
export interface ScanRestore {
  /**
   * Restores the stored scan state of `pageKey` as the watched scan of `tabId` when nothing is watched.
   * A part stored as waiting or running comes back failed with the reason `interrupted`. The marks of the
   * other blocks come from the core's page marks, so a later retry or rescan keeps them. With `takeOver` the
   * watch of another tab or page gives way. A page whose scan runs now is never restored. Single-flight per
   * tab and page: a second caller joins the running restore. The restored watch starts held when its origin is
   * not on the auto-scan site list; the flag is read before the watch is armed. False when nothing was restored.
   */
  restoreWatched(tabId: number, pageKey: string, takeOver?: boolean): Promise<boolean>;
  /**
   * Restores the stored scan state of `pageKey` as the watched scan of `tabId` when nothing is watched (with
   * `takeOver`, also over the watch of another page), then runs one check of the page under the automatic limit.
   * Single-flight per tab and page: a second caller for the same tab and page joins the running restore and
   * check and sends nothing of its own. Undefined when there was nothing to send or no watch to check.
   */
  restoreAndCheck(tabId: number, pageKey: string, takeOver?: boolean): Promise<ScanPageResult | ConceptScanError | undefined>;
  /**
   * The part states of `pageKey`: the watched scan's when it watches that page, else the stored state's.
   * Read only: it restores nothing and sends no job. Undefined when no state of the page is known.
   */
  partStatesOf(pageKey: string): Promise<ScanStatePart[] | undefined>;
  /** Runs `restore` for the page of the active tab. A failed restore leaves nothing watched, which the caller reports. */
  restoreActive(restore: (tabId: number, pageKey: string) => Promise<unknown>): Promise<void>;
}

/** Builds the stored-scan restores over the closure dependencies of the concept scanner. */
export function createScanRestore(deps: ScanRestoreDeps): ScanRestore {
  const { api, tokens, clientFor, blocked, loadBlocked, scanState, area, scanningPages, records, watched, armWatch, scanWatched, singleFlight } = deps;

  /** The in-flight restores, by tab and page: a second caller joins the running one. */
  const restoresInFlight = new Map<string, Promise<boolean>>();
  /** The in-flight restore-and-check runs, by tab and page: a second caller joins the running one. */
  const checksInFlight = new Map<string, Promise<ScanPageResult | ConceptScanError | undefined>>();

  /** True while the stored state of `pageKey` may become the watch of `tabId`. */
  const mayRestore = (tabId: number, pageKey: string, takeOver: boolean): boolean => {
    if (blocked?.() || scanningPages.includes(pageKey)) return false;
    const current = watched();
    return current === undefined || (takeOver && (current.tabId !== tabId || current.pageKey !== pageKey));
  };

  /** True when the origin of `pageKey` is on the auto-scan site list; without storage no site is listed. */
  const isAutoScanSite = async (pageKey: string): Promise<boolean> => {
    const origin = webOriginOf(pageKey);
    if (origin === null || area === undefined) return false;
    return (await new SettingsStore(area).autoScanSites()).includes(origin);
  };

  const restoreWatched = async (tabId: number, pageKey: string, takeOver = false): Promise<boolean> => {
    const key = `${tabId}|${pageKey}`;
    const inFlight = restoresInFlight.get(key);
    if (inFlight !== undefined) return inFlight;
    const promise = (async (): Promise<boolean> => {
      await loadBlocked?.();
      if (scanState === undefined || !mayRestore(tabId, pageKey, takeOver)) return false;
      const session = await tokens.loadSession();
      if (!session) return false;
      const entry = await scanState.read(pageKey);
      if (entry === null) return false;
      const restored = await restoredPage(clientFor(session), api, tabId, entry);
      if (restored === null) return false;
      // Read before the watch is armed, so no mutation can reach the restored watch before its hold is set.
      const sendsHeld = !(await isAutoScanSite(pageKey));
      // A scan that started meanwhile owns the page: its stored state belongs to that scan.
      if (!mayRestore(tabId, pageKey, takeOver)) return false;
      const { target, last, textHash } = restored;
      watched()?.rescanner.stop();
      const record = records.ensure(tabId);
      record.blockIds = [...entry.blockIds];
      record.parts = entry.parts.map((part) => ({ ...part }));
      record.target = target;
      record.explicit = entry.startedByPerson;
      armWatch({
        tabId,
        pageKey,
        first: last,
        explicit: entry.startedByPerson,
        blockIds: [...entry.blockIds],
        textHash,
        sentSinceApproval: entry.sentWithoutAsking.length,
        sentChunkIds: [...entry.sentWithoutAsking],
        sendsHeld,
      });
      return true;
    })();
    restoresInFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (restoresInFlight.get(key) === promise) restoresInFlight.delete(key);
    }
  };

  const restoreActive = async (restore: (tabId: number, pageKey: string) => Promise<unknown>): Promise<void> => {
    try {
      const tab = await userTab(api);
      if (tab?.id !== undefined && tab.url !== undefined) await restore(tab.id, pageKeyOf(tab.url));
    } catch {
      // Nothing to add: the caller answers its nothing-watched error.
    }
  };

  const partStatesOf = async (pageKey: string): Promise<ScanStatePart[] | undefined> => {
    const current = watched();
    const watchedParts = current?.pageKey === pageKey ? records.get(current.tabId)?.parts.map((part) => ({ ...part })) : undefined;
    if (scanState === undefined) return watchedParts;
    try {
      const entry = await scanState.read(pageKey);
      // The watched scan owns these parts; the stored state is the fallback when it has none. With no watched
      // scan owning them, a stored waiting or running part was interrupted.
      return watchedParts ?? entry?.parts.map((part) => partOf(restoredChunk(part)));
    } catch {
      // A storage error must not reject the caller's page read: no part states, but the page still comes back.
      return watchedParts;
    }
  };

  const restoreAndCheck = async (tabId: number, pageKey: string, takeOver = false): Promise<ScanPageResult | ConceptScanError | undefined> => {
    const key = `${tabId}|${pageKey}`;
    const inFlight = checksInFlight.get(key);
    if (inFlight !== undefined) return inFlight;
    const promise = (async (): Promise<ScanPageResult | ConceptScanError | undefined> => {
      await restoreWatched(tabId, pageKey, takeOver);
      const current = watched();
      if (current === undefined || current.tabId !== tabId || current.pageKey !== pageKey) return undefined;
      if (blocked?.()) return undefined;
      if (current.running) {
        current.pending = true;
        return undefined;
      }
      return singleFlight(current, () => scanWatched(current));
    })();
    checksInFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (checksInFlight.get(key) === promise) checksInFlight.delete(key);
    }
  };

  return { restoreWatched, restoreAndCheck, partStatesOf, restoreActive };
}
