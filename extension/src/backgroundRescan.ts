import type { ChromeLike, PageRefusal } from "./messages";
import type { CoreClient } from "./coreClient";
import type { PageMarks, ScanConceptItem } from "./coreClientTypes";
import {
  extractConceptChunk,
  extractedChunks,
  runConceptScan,
  SCAN_EXTRACT_WINDOW,
  type ChunkBlock,
  type ChunkTarget,
  type ConceptScanError,
  type ConceptScanResult,
  type ScanChunkEvent,
  type ScanChunkStatus,
} from "./conceptScan";
import { SCAN_CANCELLED } from "./config";
import { EXAM_MODE_CODE } from "./examModeGate";
import { cancelMatchJobs, jobFailureFields } from "./conceptScanJobs";
import { UNCHANGED_SKIP_REASON } from "./conceptScanPlan";
import { readPage, type PageRead } from "./pageRead";
import { userTab } from "./panelFallback";
import { createRescanner, mergeMarks, type Rescanner } from "./rescan";
import { createScanSlots } from "./scanSlots";
import type { ScannedPageStore } from "./scannedPages";
import type { ScanStateEntry, ScanStatePart, ScanStateStore } from "./scanStateStore";
import { RESCAN_AUTO_PARTS_DEFAULT, SettingsStore } from "./settingsStore";
import type { ScanUseReport } from "./scanUsage";
import { webOriginOf } from "./webOrigin";
import type { StorageArea, TokenStore } from "./tokenStore";
import type { Session } from "./types";

/** Quiet time after the last page change before the concept rescan runs, in milliseconds. */
const RESCAN_DEBOUNCE_MS = 1500;

/** The page key: the URL without its fragment (the core keys classifications by it). */
export function pageKeyOf(url: string): string {
  const page = new URL(url);
  page.hash = "";
  return page.toString();
}

/** True when `url` is the page `pageKey` (the URL without its fragment); an unparsable url is another page. */
function isSamePage(url: string, pageKey: string): boolean {
  try {
    return pageKeyOf(url) === pageKey;
  } catch {
    return false;
  }
}

/**
 * 32-bit FNV-1a hash of the block texts, as hex. The JSON array keeps texts apart (["a b"] and ["a", "b"] differ).
 * A hash collision would skip one rescan of a changed page; the chance is about one in 4 billion per rescan.
 */
function textHashOf(texts: readonly string[]): string {
  const json = JSON.stringify(texts);
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i += 1) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * The page block id each chunk of a rescan is stored under (index = chunk id). A chunk that did not fail takes its
 * fresh id. A failed chunk keeps the id its old blocks were stored under: its fresh id when the old scan had that
 * block; else its old id when the fresh page no longer has that block (same chunk, edited text); else its fresh id.
 */
function keptBlockIds(fresh: readonly string[], old: readonly string[], next: ConceptScanResult): string[] {
  const failed = new Set(next.chunks.filter((status) => status.state === "failed").map((status) => status.chunkId));
  return fresh.map((id, chunkId) => {
    if (!failed.has(chunkId) || old.includes(id)) return id;
    const oldId = old[chunkId];
    return oldId !== undefined && !fresh.includes(oldId) ? oldId : id;
  });
}

/**
 * Merges a rescan into the previous result: concepts known before keep their state, the rest take the new one.
 * A chunk that failed in the rescan, and a chunk the rescan skipped as unchanged, keep the previous blocks under
 * their id in `keptIds` (index = chunk id). An unchanged chunk also keeps the previous part state, under its new
 * index; `oldIds` (index = previous chunk id) finds that state.
 */
function mergeScanResult(
  prev: ConceptScanResult,
  next: ConceptScanResult,
  keptIds: readonly string[],
  oldIds: readonly string[],
): ConceptScanResult {
  const carriedBlockIds = new Set<string>();
  for (const status of next.chunks) {
    const blockId = keptIds[status.chunkId];
    const carried = status.state === "failed" || status.reason === UNCHANGED_SKIP_REASON;
    if (carried && blockId !== undefined) carriedBlockIds.add(blockId);
  }
  const nextBlockIds = new Set(next.blocks.map((block) => block.blockId));
  const kept = prev.blocks.filter((block) => carriedBlockIds.has(block.blockId) && !nextBlockIds.has(block.blockId));
  const allBlocks = [...next.blocks, ...kept];
  const merged = mergeMarks(
    prev.blocks.flatMap((block) => block.concepts),
    allBlocks.flatMap((block) => block.concepts),
  );
  let at = 0;
  const blocks = allBlocks.map((block) => ({
    ...block,
    concepts: block.concepts.map(() => merged[at++]),
  }));
  const chunks = next.chunks.map((status) => {
    if (status.reason !== UNCHANGED_SKIP_REASON) return status;
    const oldIndex = oldIds.indexOf(keptIds[status.chunkId] ?? "");
    const prior = oldIndex < 0 ? undefined : prev.chunks[oldIndex];
    return prior === undefined ? status : { ...prior, chunkId: status.chunkId };
  });
  return { ...next, blocks, chunks };
}

/**
 * Puts a chunk's event into the merged result: its status always follows the event; its blocks are replaced
 * only by a done event, so a failed retry keeps the blocks the chunk had. `oldBlockId` is the page block id
 * the chunk's blocks were scanned under; those blocks go, whatever the new block text is.
 */
function withChunkEvent(
  last: ConceptScanResult,
  oldBlockId: string | undefined,
  event: ScanChunkEvent,
): ConceptScanResult {
  const chunks = last.chunks.map((status) =>
    status.chunkId === event.chunkId
      ? { chunkId: event.chunkId, state: event.state, reason: event.reason, code: event.code, detail: event.detail }
      : status,
  );
  if (event.state !== "done") return { ...last, chunks };
  const blocks = last.blocks.filter((item) => item.blockId !== oldBlockId).concat(event.blocks ?? []);
  return { ...last, blocks, chunks };
}

/** A concept scan result with the number of blocks the secret filter left out of it. */
export type ScanPageResult = ConceptScanResult & { secretBlocks: number };

/** The scan error of a page that cannot be read: the refusal code is its `code`, and no core request is sent. */
export function refusalError(refusal: PageRefusal): ConceptScanError {
  return { error: `page cannot be scanned: ${refusal}`, code: refusal };
}

/** The reason a part stored as waiting or running gets when the scan it belonged to was interrupted. */
const INTERRUPTED_REASON = "interrupted";

/** Review states the core may report for a stored concept mark; anything else counts as new. */
const REVIEW_STATES: readonly string[] = ["known", "learning", "new"];

/** One stored page-marks block as a scan block, so a restored watch keeps the page's marks. */
function marksBlockOf(block: PageMarks["blocks"][number]): ChunkBlock {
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
function targetOfMarks(marks: PageMarks): ChunkTarget {
  return { areaId: marks.area_id, topicId: marks.topic_id, area: marks.area, topic: marks.topic };
}

/** The page topic the core classified `pageKey` as, for a scan stopped before any part ended; null when it has none. */
async function classifiedTarget(client: CoreClient, pageKey: string): Promise<ChunkTarget | null> {
  const found = await client.getClassification(pageKey);
  if (found === null || typeof found.area_id !== "number") return null;
  return { areaId: found.area_id, topicId: found.topic_id, area: found.area, topic: found.topic };
}

/** The stored part as a chunk status; a part the interrupted scan never finished comes back failed. */
function restoredChunk(part: ScanStatePart): ScanChunkStatus {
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

/** Copies a chunk status into the stored part shape (the optional fields only when set). */
function partOf(status: ScanChunkStatus): ScanStatePart {
  return {
    chunkId: status.chunkId,
    state: status.state,
    ...(status.reason === undefined ? {} : { reason: status.reason }),
    ...(status.code === undefined ? {} : { code: status.code }),
  };
}

/** The watched page: its tab, page key and last merged result. */
interface WatchedScan {
  tabId: number;
  pageKey: string;
  result: ConceptScanResult;
}

/** What the concept scan and its rescan need from the backend. */
interface ConceptScannerDeps {
  api: ChromeLike;
  tokens: TokenStore;
  clientFor(session: Session): CoreClient;
  pollMs: number;
  maxWaitMs: number;
  /** True while scans must not start (exam mode on): a pending rescan then does nothing. */
  blocked?: () => boolean;
  /** Reads what `blocked` answers from storage; a restore waits for it, as a new process has not read it yet. */
  loadBlocked?: () => Promise<void>;
  /** Cancels of the running scans; a rescan registers its own so a Stop reaches it. Default: a set nothing reads. */
  runningCancels?: Set<() => void>;
  /** Remembers the skipped blocks of each scanned page. Default: none, so every chunk of a repeat scan runs. */
  pages?: ScannedPageStore;
  /** Starts the chunk report of a rescan of `tabId`, shown over the highlights of `shown`; `end` closes it. Default: none. */
  reportRescan?(tabId: number, shown: ConceptScanResult): { onChunk(event: ScanChunkEvent): void; end(): void };
  /** Where the rescan limit (`kata.rescanAutoParts`) is read from. Default: none, so the built-in limit applies. */
  area?: StorageArea;
  /** Reports how many changed parts wait for the person's approval, each time that count changes. Default: none. */
  onChangedPartsWaiting?(report: { tabId: number; pageKey: string; count: number }): void;
  /** Receives the use of each scan, rescan and part retry that ran a job with usage. Default: none. */
  reportScanUse?(report: ScanUseReport): void;
  /**
   * The scan-state store the scan writes and a restart reads back. Default: none, so nothing is
   * stored and nothing is restored.
   */
  scanState?: ScanStateStore;
}

/** The concept scan of a page and the rescan that follows it. */
interface ConceptScanner {
  /**
   * Runs the concept scan over the blocks of a page already read; `onChunk` gets every chunk event. With `only`,
   * just the blocks with those ids are extracted; the others are skipped as unchanged. `explicit` marks a scan
   * the person started, stored with the scan state.
   */
  scanBlocks(
    session: Session,
    tabId: number,
    pageKey: string,
    page: PageRead,
    signal?: AbortSignal,
    onChunk?: (event: ScanChunkEvent) => void,
    only?: ReadonlySet<string>,
    explicit?: boolean,
  ): Promise<ScanPageResult | ConceptScanError>;
  /** Watches the page of `tabId` and rescans it on change, keeping `first` as the last result. */
  startRescan(tabId: number, pageKey: string, first: ConceptScanResult, explicit?: boolean): void;
  /** Stops the rescan in progress, if any. */
  stopRescan(): void;
  /**
   * Ends the session: stops the rescan, aborts the scans running now, and makes every write of a scan begun
   * before this call a no-op, so the old session's scan state and scan use never reach storage.
   */
  endSession(): void;
  /**
   * Sends every changed part of the watched page that waits for approval and answers the merged page. Checks the
   * exam mode first (an error with code `exam_mode`). With nothing watched it first restores the stored scan of
   * the active tab's page; an error when there is none. Stop ends it.
   */
  scanChangedParts(session: Session, signal?: AbortSignal): Promise<ConceptScanResult | ConceptScanError>;
  /**
   * Runs one chunk of the watched scan again. Checks that the active tab still shows the watched page with the
   * same number of blocks; else an error. Reports `running`, then `done` or `failed` through the reporter that
   * `reporterFor` makes for the watched page, updates the watched result and returns the final event.
   * With nothing watched it first restores and checks the active tab's page; an error when that leaves no watch.
   */
  retryChunk(
    session: Session,
    chunkId: number,
    reporterFor: (watched: WatchedScan) => (event: ScanChunkEvent) => void,
    signal?: AbortSignal,
  ): Promise<ScanChunkEvent | ConceptScanError>;
  /** The watched page, its tab and its last merged result (scan plus rescans), or undefined when nothing is watched. */
  current(): WatchedScan | undefined;
  /**
   * Restores the stored scan state of `pageKey` as the watched scan of `tabId` when nothing is watched (with
   * `takeOver`, also over the watch of another page), then runs one check of the page under the automatic limit.
   * Single-flight per tab and page: a second caller for the same tab and page joins the running restore and
   * check and sends nothing of its own. Undefined when there was nothing to send or no watch to check.
   */
  restoreAndCheck(tabId: number, pageKey: string, takeOver?: boolean): Promise<ScanPageResult | ConceptScanError | undefined>;
  /**
   * The part states of `pageKey`: the watched scan's, else the stored state's. Read only; restores nothing and
   * sends no job. Undefined when no state of the page is known.
   */
  partStatesOf(pageKey: string): Promise<ScanStatePart[] | undefined>;
  /**
   * A watched page changed in the DOM: restarts the rescan debounce for that tab. With nothing watched, a change
   * of the active tab restores and checks its stored scan.
   */
  pageMutated(tabId: number): void;
  /**
   * Stops the rescan when the watched tab navigates away. With `url`, a change to the same page (another fragment)
   * keeps the rescan; an unparsable url counts as another page.
   */
  tabNavigated(tabId: number, url?: string): void;
}

/** Builds the concept scanner over the chrome tabs API, the token store and the core client factory. */
export function createConceptScanner(deps: ConceptScannerDeps): ConceptScanner {
  const { api, tokens, clientFor, pollMs, maxWaitMs, blocked, runningCancels = new Set<() => void>(), pages, reportRescan, area, onChangedPartsWaiting, scanState, loadBlocked, reportScanUse } = deps;
  // One slot set over all scans and rescans: the page of the active tab gets the next free slot.
  const slots = createScanSlots(SCAN_EXTRACT_WINDOW, async () => (await userTab(api))?.id);

  /**
   * The rescan in progress: its tab, page key, last merged result, stop function, and the single-flight flags:
   * `running` settles when the unresolved scan ends, `pending` when a trigger arrived during that scan.
   */
  let watched:
    | {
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
    | undefined;
  type WatchedRescan = NonNullable<typeof watched>;
  /** Mutation callbacks of the watched pages, by tab id. */
  const mutationHandlers = new Map<number, () => void>();
  /** Page block ids of the last scan of each tab; index = chunk id. A chunk's blocks carry its page block id. */
  const blockIdsByTab = new Map<number, string[]>();
  /** Text hash of the last scan of each tab (see textHashOf). */
  const textHashByTab = new Map<number, string>();
  /** The part states the last scan of each tab reported, by chunk id. */
  const partsByTab = new Map<number, ScanStatePart[]>();
  /** The page topic the last scan of each tab found, when it found one. */
  const targetByTab = new Map<number, ChunkTarget>();
  /** Whether the last scan of each tab was started by the person. */
  const explicitByTab = new Map<number, boolean>();
  /** The page keys of the scans that run now, one item per scan: their stored state is never restored. */
  const scanningPages: string[] = [];
  /** Tabs whose watch ended in this process: a part retry or a page change there restores nothing. */
  const stoppedTabs = new Set<number>();
  /** Bumped by endSession: a scan or watch armed under an older generation writes nothing more. */
  let sessionGeneration = 0;

  const snapshotOf = (current: { tabId: number; pageKey: string; last: ConceptScanResult }): WatchedScan => ({
    tabId: current.tabId,
    pageKey: current.pageKey,
    result: current.last,
  });

  /**
   * Writes the scan state of one tab's page: the plan and each part's state as the last scan of the tab
   * reported them, and the parts sent without asking while that page is watched. Without a store this
   * does nothing. A write armed under an older session generation does nothing too.
   */
  const persistState = async (tabId: number, pageKey: string, generation: number): Promise<void> => {
    if (scanState === undefined || generation !== sessionGeneration) return;
    const current = watched?.tabId === tabId && watched.pageKey === pageKey ? watched : undefined;
    const target = targetByTab.get(tabId);
    const entry: ScanStateEntry = {
      pageKey,
      target: target === undefined ? null : { ...target },
      startedByPerson: explicitByTab.get(tabId) ?? current?.explicit === true,
      // A watched page keeps its own block ids: a failed changed chunk keeps the id it was stored under.
      blockIds: [...(current?.blockIds ?? blockIdsByTab.get(tabId) ?? [])],
      parts: (partsByTab.get(tabId) ?? []).filter((part) => part !== undefined),
      sentWithoutAsking: current === undefined ? [] : [...current.sentChunkIds],
    };
    await scanState.write(entry);
  };

  /** Match jobs the retries of the watched scan kept, and the client that cancels them; a Stop cancels each once. */
  const retryMatchJobs = new Set<number>();
  let retryClient: CoreClient | undefined;
  const cancelRetryMatchJobs = (): void => {
    const client = retryClient;
    retryClient = undefined;
    if (client !== undefined) cancelMatchJobs(client, retryMatchJobs).catch(() => undefined);
  };

  const stopRescan = (): void => {
    if (watched !== undefined) stoppedTabs.add(watched.tabId);
    watched?.rescanner.stop();
    watched = undefined;
    cancelRetryMatchJobs();
  };

  const endSession = (): void => {
    sessionGeneration += 1;
    stopRescan();
    // Each running scan removes its own cancel from the set when it ends, so a copy is walked.
    for (const cancel of [...runningCancels]) cancel();
  };

  /** Runs the concept scan over the blocks of a page read from `tabId` and remembers their block ids and text hash. */
  const scanBlocks = async (
    session: Session,
    tabId: number,
    pageKey: string,
    page: PageRead,
    signal?: AbortSignal,
    onChunk?: (event: ScanChunkEvent) => void,
    only?: ReadonlySet<string>,
    explicit = false,
  ): Promise<ScanPageResult | ConceptScanError> => {
    const { blocks } = page;
    blockIdsByTab.set(
      tabId,
      blocks.map((block) => block.id),
    );
    textHashByTab.set(tabId, textHashOf(blocks.map((block) => block.text)));
    // Each part's state as the scan reports it, stored with the scan state as the part ends.
    const parts: ScanStatePart[] = [];
    partsByTab.set(tabId, parts);
    targetByTab.delete(tabId);
    explicitByTab.set(tabId, explicit);
    // Written only once the plan is known (a scan that failed before keeps the older state) and only while this
    // is the newest scan of the tab, so it never writes the parts of another page. A rescan (`only`) writes
    // nothing here: sendChanged writes its merged parts, so a stopped rescan keeps the stored done and failed parts.
    const generation = sessionGeneration;
    const persistScan = (): Promise<void> =>
      only === undefined && parts.length > 0 && partsByTab.get(tabId) === parts
        ? persistState(tabId, pageKey, generation).catch(() => undefined)
        : Promise.resolve();
    const record = (event: ScanChunkEvent): void => {
      parts[event.chunkId] = partOf(event);
      if (event.target !== undefined) targetByTab.set(tabId, event.target);
      // The store serializes its writes, so the per-part write can run ahead of the caller's event.
      void persistScan();
      onChunk?.(event);
    };
    const slot = <T>(job: () => Promise<T>): Promise<T> => slots.run(tabId, job, signal);
    scanningPages.push(pageKey);
    let result: ConceptScanResult | ConceptScanError;
    try {
      result = await runConceptScan(clientFor(session), { pageKey, url: page.url, title: page.title, blocks }, { pollMs, maxWaitMs, signal, onChunk: record, pages, slot, only });
    } finally {
      scanningPages.splice(scanningPages.indexOf(pageKey), 1);
    }
    // A rescan sends only the changed blocks (`only`); every other scan of the page is a first scan.
    // A scan that ran past endSession is reported as cancelled: its use, parts and target stay out of storage.
    if (generation !== sessionGeneration) return { error: SCAN_CANCELLED };
    if (result.usage !== undefined) reportScanUse?.({ pageKey, kind: only === undefined ? "scan" : "changes", rows: result.usage });
    if (!("error" in result)) {
      for (const status of result.chunks) parts[status.chunkId] = partOf(status);
      targetByTab.set(tabId, { areaId: result.areaId, topicId: result.topicId, area: result.area, topic: result.topic });
    }
    // A scan stopped halfway still leaves its finished parts stored.
    await persistScan();
    return "error" in result ? result : { ...result, secretBlocks: page.secretBlocks };
  };

  const retryChunk = async (
    session: Session,
    chunkId: number,
    reporterFor: (watched: WatchedScan) => (event: ScanChunkEvent) => void,
    signal?: AbortSignal,
  ): Promise<ScanChunkEvent | ConceptScanError> => {
    // After a stopped background process nothing is watched: restore and check the active tab's page first.
    if (watched === undefined) {
      await restoreActive(async (tabId, pageKey) => {
        if (!stoppedTabs.has(tabId)) await restoreAndCheck(tabId, pageKey);
      });
    }
    const current = watched;
    if (!current) return { error: "no scan to retry" };
    const tab = await userTab(api);
    if (tab?.id !== current.tabId) return { error: "page changed since the scan" };
    const read = await readPage(api, current.tabId, {
      explicit: current.explicit,
    });
    if (read.kind === "refused") return refusalError(read.refusal);
    const { page } = read;
    if (pageKeyOf(page.url) !== current.pageKey) return { error: "page changed since the scan" };
    if (page.blocks.length !== current.last.chunks.length) return { error: "page changed since the scan" };
    const block = page.blocks[chunkId];
    if (!block) return { error: `no chunk ${chunkId} on the page` };
    const oldBlockId = current.blockIds[chunkId];
    const { areaId, topicId, area, topic } = current.last;
    const target = { areaId, topicId, area, topic };
    // Total counts the chunks the scan extracted (not skipped), as a scan's total does; the retried chunk counts too.
    const extracted = extractedChunks(current.last.chunks, chunkId);
    const total = extracted.length;
    const position = extracted.findIndex((chunk) => chunk.chunkId === chunkId) + 1;
    const onChunk = reporterFor(snapshotOf(current));
    let event: ScanChunkEvent;
    let cancelled = false;
    try {
      const client = clientFor(session);
      // The retry takes a slot of the scan's set: it reports running and queues its job only when the slot is granted.
      // The retry sends its own place among the scan's extracted chunks: the 0-based index and the same total.
      const extract = await slots.run(
        current.tabId,
        () => {
          onChunk({ chunkId, state: "running", index: chunkId, total, position });
          return extractConceptChunk(
            client,
            target,
            current.pageKey,
            chunkId,
            block,
            { pollMs, maxWaitMs, signal },
            undefined,
            { url: page.url, title: page.title, part: { index: position - 1, total } },
          );
        },
        signal,
      );
      if (extract.usage !== undefined && current.generation === sessionGeneration) {
        reportScanUse?.({ pageKey: current.pageKey, kind: "retry", rows: extract.usage });
      }
      // The retry's match jobs are kept like the scan's: a Stop cancels them once.
      retryClient = client;
      for (const jobId of extract.matchJobIds) retryMatchJobs.add(jobId);
      // A Stop that ended the watched scan during this retry cancels the match jobs it just kept.
      if (watched !== current || signal?.aborted === true) cancelRetryMatchJobs();
      // The lines the extract could not read have no reader in the panel: the retry event carries no badLines.
      event = {
        chunkId,
        state: "done",
        index: chunkId,
        total,
        position,
        blocks: extract.blocks,
        ...(extract.provider === undefined ? {} : { provider: extract.provider }),
        ...(extract.model === undefined ? {} : { model: extract.model }),
        target,
      };
    } catch (err) {
      // A cancelled retry still ends the chunk: its `running` state gets a `failed` event, then the error reply.
      cancelled = signal?.aborted === true;
      const reason = cancelled ? "cancelled" : err instanceof Error ? err.message : String(err);
      event = {
        chunkId,
        state: "failed",
        index: chunkId,
        total,
        position,
        reason,
        ...jobFailureFields(err),
      };
    }
    if (watched === current) {
      current.last = withChunkEvent(current.last, oldBlockId, event);
      if (event.state === "done") current.blockIds[chunkId] = block.id;
      const parts = partsByTab.get(current.tabId) ?? [];
      parts[chunkId] = partOf(event);
      partsByTab.set(current.tabId, parts);
      await persistState(current.tabId, current.pageKey, current.generation).catch(() => undefined);
    }
    // The final event reports after the merge: its highlights then hold the new blocks, not the old ones.
    reporterFor(snapshotOf(current))(event);
    return cancelled ? { error: SCAN_CANCELLED, cancelled: true } : event;
  };

  /** Reports the waiting count of the watched page when it differs from the last report. */
  const setWaitingParts = (current: WatchedRescan, count: number): void => {
    if (current.waitingParts === count) return;
    current.waitingParts = count;
    onChangedPartsWaiting?.({ tabId: current.tabId, pageKey: current.pageKey, count });
  };

  /** The blocks of the page the last scan did not have: a changed text has a new block id, a moved block keeps its id. */
  const changedBlockIds = (current: WatchedRescan, blocks: readonly { id: string }[]): Set<string> => {
    const lastIds = new Set(current.blockIds);
    return new Set(blocks.map((block) => block.id).filter((id) => !lastIds.has(id)));
  };

  /** Extracts the changed blocks of the read page and merges them into the watched result. A failed scan keeps the last good one. */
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
    if ("error" in next || watched !== current) return next;
    const fresh = blockIdsByTab.get(current.tabId);
    const kept = fresh ? keptBlockIds(fresh, current.blockIds, next) : current.blockIds;
    current.last = mergeScanResult(current.last, next, kept, current.blockIds);
    current.blockIds = kept;
    current.textHash = textHash;
    // After each rescan: the merged part states go to the scan state.
    partsByTab.set(
      current.tabId,
      current.last.chunks.map(partOf),
    );
    await persistState(current.tabId, current.pageKey, current.generation).catch(() => undefined);
    return next;
  };

  /** Runs sendChanged under a cancel that Stop reaches: `onStop` runs first, then the send aborts. */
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

  /**
   * One scan of the watched page, sent without asking only while the changed parts fit in the limit left; the
   * others wait for approval. A page with the same block texts queues no job. Answers what the send returned.
   */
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
      await persistState(current.tabId, current.pageKey, current.generation).catch(() => undefined);
    }
    return sent;
  };

  /**
   * Runs `job` as the one send of the watched page: a trigger during it only sets `pending`, and one trailing
   * rescan follows it (also a failed one) when the watched page is still the same.
   */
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
      if (current.pending && watched === current) {
        current.pending = false;
        rescanOnce(current.tabId).catch(() => undefined);
      }
    }
  };

  /** Reads the watched page and sends all its changed parts; the count of parts sent without asking starts again at zero. */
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
    await persistState(current.tabId, current.pageKey, current.generation).catch(() => undefined);
    if (watched !== current) return { error: SCAN_CANCELLED, cancelled: true };
    return current.last;
  };

  /** Sends every waiting part of the watched page. A running send ends first, so no block is sent twice. */
  const scanChangedParts = async (session: Session, signal?: AbortSignal): Promise<ConceptScanResult | ConceptScanError> => {
    const refused: ConceptScanError = { error: "exam mode is on: changed parts are not sent", code: EXAM_MODE_CODE };
    if (blocked?.()) return refused;
    let current = watched;
    if (current === undefined) {
      // After a stopped background process nothing is watched: restore the active tab's stored state first,
      // then send its waiting parts. No automatic check runs here.
      await restoreActive((tabId, pageKey) => restoreWatched(tabId, pageKey));
      current = watched;
      // The restore read the exam flag: in exam mode it restored nothing.
      if (blocked?.()) return refused;
    }
    if (!current) return { error: "no scan to rescan" };
    while (current.running) await current.running;
    // A Stop, a new scan or exam mode may have arrived during the wait.
    if (signal?.aborted === true || watched !== current) return { error: SCAN_CANCELLED, cancelled: true };
    if (blocked?.()) return refused;
    return singleFlight(current, () => sendWaiting(current, session, signal));
  };

  /** One rescan, single-flight (see singleFlight): none while blocked. */
  const rescanOnce = async (tabId: number): Promise<void> => {
    if (blocked?.()) return;
    const current = watched;
    if (!current || current.tabId !== tabId) return;
    if (current.running) {
      current.pending = true;
      return;
    }
    await singleFlight(current, () => scanWatched(current)).catch(() => undefined);
  };

  /** Arms the rescan watch of a tab's page over `first`; the caller sets the counts the scan starts with. */
  const armWatch = (
    tabId: number,
    pageKey: string,
    first: ConceptScanResult,
    explicit: boolean,
    blockIds: string[],
    textHash: string | undefined,
    sentSinceApproval: number,
    sentChunkIds: number[],
    sendsHeld: boolean,
  ): void => {
    const rescanner = createRescanner({
      observe(onMutation) {
        mutationHandlers.set(tabId, onMutation);
        api.tabs.sendMessage(tabId, { type: "watch" }).catch(() => undefined);
        return () => {
          if (mutationHandlers.get(tabId) === onMutation) mutationHandlers.delete(tabId);
          api.tabs.sendMessage(tabId, { type: "unwatch" }).catch(() => undefined);
        };
      },
      debounceMs: RESCAN_DEBOUNCE_MS,
      setTimer: (fire, ms) => setTimeout(fire, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      onRescan: () => {
        rescanOnce(tabId).catch(() => undefined);
      },
    });
    watched = {
      generation: sessionGeneration,
      tabId,
      pageKey,
      last: first,
      explicit,
      blockIds,
      textHash,
      rescanner,
      running: undefined,
      pending: false,
      sentSinceApproval,
      sentChunkIds,
      waitingParts: 0,
      sendsHeld,
    };
  };

  const startRescan = (tabId: number, pageKey: string, first: ConceptScanResult, explicit = false): void => {
    // A scan the person started (or approved) starts the count again; an automatic scan of the same page keeps it.
    const previous = watched;
    const keepsCount = !explicit && previous?.tabId === tabId && previous.pageKey === pageKey;
    explicitByTab.set(tabId, explicit);
    partsByTab.set(tabId, (first.chunks ?? []).map(partOf));
    armWatch(
      tabId,
      pageKey,
      first,
      explicit,
      blockIdsByTab.get(tabId) ?? [],
      textHashByTab.get(tabId),
      keepsCount ? previous.sentSinceApproval : 0,
      keepsCount ? [...previous.sentChunkIds] : [],
      false,
    );
    void persistState(tabId, pageKey, sessionGeneration).catch(() => undefined);
  };

  /**
   * The watched result of a stored entry: its parts, and the core marks of the blocks the page still has. A page
   * with the stored blocks is unchanged: its text hash is then known, so the check sends nothing. Null when the
   * tab shows another page or no topic is known.
   */
  const restoredPage = async (
    client: CoreClient,
    tabId: number,
    entry: ScanStateEntry,
  ): Promise<{ target: ChunkTarget; last: ConceptScanResult; textHash: string | undefined } | null> => {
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
  };

  /** The in-flight restores, by tab and page: a second caller joins the running one. */
  const restoresInFlight = new Map<string, Promise<boolean>>();
  /** The in-flight restore-and-check runs, by tab and page: a second caller joins the running one. */
  const checksInFlight = new Map<string, Promise<ScanPageResult | ConceptScanError | undefined>>();

  /**
   * Restores the stored scan state of `pageKey` as the watched scan of `tabId` when nothing is watched.
   * A part stored as waiting or running comes back failed with the reason `interrupted`. The marks of the
   * other blocks come from the core's page marks, so a later retry or rescan keeps them. With `takeOver` the
   * watch of another tab or page gives way. A page whose scan runs now is never restored. Single-flight per
   * tab and page: a second caller joins the running restore. The restored watch starts held when its origin is
   * not on the auto-scan site list; the flag is read before the watch is armed. False when nothing was restored.
   */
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
      const restored = await restoredPage(clientFor(session), tabId, entry);
      if (restored === null) return false;
      // Read before the watch is armed, so no mutation can reach the restored watch before its hold is set.
      const sendsHeld = !(await isAutoScanSite(pageKey));
      // A scan that started meanwhile owns the page: its stored state belongs to that scan.
      if (!mayRestore(tabId, pageKey, takeOver)) return false;
      const { target, last, textHash } = restored;
      watched?.rescanner.stop();
      blockIdsByTab.set(tabId, [...entry.blockIds]);
      partsByTab.set(tabId, entry.parts.map((part) => ({ ...part })));
      targetByTab.set(tabId, target);
      explicitByTab.set(tabId, entry.startedByPerson);
      armWatch(tabId, pageKey, last, entry.startedByPerson, [...entry.blockIds], textHash, entry.sentWithoutAsking.length, [...entry.sentWithoutAsking], sendsHeld);
      return true;
    })();
    restoresInFlight.set(key, promise);
    try {
      return await promise;
    } finally {
      if (restoresInFlight.get(key) === promise) restoresInFlight.delete(key);
    }
  };

  /** True while the stored state of `pageKey` may become the watch of `tabId`. */
  const mayRestore = (tabId: number, pageKey: string, takeOver: boolean): boolean => {
    if (blocked?.() || scanningPages.includes(pageKey)) return false;
    return watched === undefined || (takeOver && (watched.tabId !== tabId || watched.pageKey !== pageKey));
  };

  /** Runs `restore` for the page of the active tab. A failed restore leaves nothing watched, which the caller reports. */
  const restoreActive = async (restore: (tabId: number, pageKey: string) => Promise<unknown>): Promise<void> => {
    try {
      const tab = await userTab(api);
      if (tab?.id !== undefined && tab.url !== undefined) await restore(tab.id, pageKeyOf(tab.url));
    } catch {
      // Nothing to add: the caller answers its nothing-watched error.
    }
  };

  /**
   * The part states of `pageKey`: the watched scan's when it watches that page, else the stored state's.
   * Read only: it restores nothing and sends no job. Undefined when no state of the page is known.
   */
  const partStatesOf = async (pageKey: string): Promise<ScanStatePart[] | undefined> => {
    const watchedParts =
      watched?.pageKey === pageKey ? partsByTab.get(watched.tabId)?.map((part) => ({ ...part })) : undefined;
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

  /** True when the origin of `pageKey` is on the auto-scan site list; without storage no site is listed. */
  const isAutoScanSite = async (pageKey: string): Promise<boolean> => {
    const origin = webOriginOf(pageKey);
    if (origin === null || area === undefined) return false;
    return (await new SettingsStore(area).autoScanSites()).includes(origin);
  };

  const restoreAndCheck = async (tabId: number, pageKey: string, takeOver = false): Promise<ScanPageResult | ConceptScanError | undefined> => {
    const key = `${tabId}|${pageKey}`;
    const inFlight = checksInFlight.get(key);
    if (inFlight !== undefined) return inFlight;
    const promise = (async (): Promise<ScanPageResult | ConceptScanError | undefined> => {
      await restoreWatched(tabId, pageKey, takeOver);
      const current = watched;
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

  return {
    scanBlocks,
    retryChunk,
    startRescan,
    stopRescan,
    endSession,
    scanChangedParts,
    restoreAndCheck,
    partStatesOf,
    current: () => (watched ? snapshotOf(watched) : undefined),
    pageMutated(tabId) {
      const onMutation = mutationHandlers.get(tabId);
      if (onMutation !== undefined) {
        onMutation();
      } else if (watched === undefined && scanState !== undefined && !stoppedTabs.has(tabId)) {
        void restoreActive(async (activeId, pageKey) => {
          if (activeId === tabId) await restoreAndCheck(tabId, pageKey);
        });
      }
    },
    tabNavigated(tabId, url) {
      if (watched?.tabId !== tabId) return;
      if (url !== undefined && isSamePage(url, watched.pageKey)) return;
      stopRescan();
    },
  };
}
