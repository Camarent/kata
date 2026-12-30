import type { ChromeLike } from "./messages";
import type { CoreClient } from "./coreClient";
import {
  extractConceptChunk,
  extractedChunks,
  runConceptScan,
  SCAN_EXTRACT_WINDOW,
  type ConceptScanError,
  type ConceptScanResult,
  type ScanChunkEvent,
} from "./conceptScan";
import { createChangedParts, refusalError, type ArmWatchParams, type ScanPageResult, type WatchedRescan } from "./changedParts";
export { refusalError } from "./changedParts";
export type { ScanPageResult } from "./changedParts";
import { isSamePage, pageKeyOf, partOf, textHashOf, withChunkEvent } from "./rescanMerge";
export { pageKeyOf } from "./rescanMerge";
import { SCAN_CANCELLED } from "./config";
import { cancelMatchJobs, jobFailureFields } from "./conceptScanJobs";
import { readPage, type PageRead } from "./pageRead";
import { userTab } from "./panelFallback";
import { createRescanner } from "./rescan";
import { createScanSlots } from "./scanSlots";
import { createScanRestore } from "./scanRestore";
import type { ScannedPageStore } from "./scannedPages";
import type { ScanStatePart, ScanStateStore } from "./scanStateStore";
import type { ScanUseReport } from "./scanUsage";
import { createTabScanRecords } from "./tabScanRecord";
import type { StorageArea, TokenStore } from "./tokenStore";
import type { Session } from "./types";

/** Quiet time after the last page change before the concept rescan runs, in milliseconds. */
const RESCAN_DEBOUNCE_MS = 1500;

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

  let watched: WatchedRescan | undefined;
  /** Mutation callbacks of the watched pages, by tab id. */
  const mutationHandlers = new Map<number, () => void>();
  /** The page keys of the scans that run now, one item per scan: their stored state is never restored. */
  const scanningPages: string[] = [];
  /** Tabs whose watch ended in this process: a part retry or a page change there restores nothing. */
  const stoppedTabs = new Set<number>();
  /** Bumped by endSession: a scan or watch armed under an older generation writes nothing more. */
  let sessionGeneration = 0;

  /** One record per tab: the last scan's block ids, text hash, part states, target and origin; owns the scan-state write. */
  const records = createTabScanRecords({ scanState, watched: () => watched, sessionGeneration: () => sessionGeneration });

  const snapshotOf = (current: { tabId: number; pageKey: string; last: ConceptScanResult }): WatchedScan => ({
    tabId: current.tabId,
    pageKey: current.pageKey,
    result: current.last,
  });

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
    const tabRecord = records.ensure(tabId);
    tabRecord.blockIds = blocks.map((block) => block.id);
    tabRecord.textHash = textHashOf(blocks.map((block) => block.text));
    // Each part's state as the scan reports it, stored with the scan state as the part ends.
    const parts: ScanStatePart[] = [];
    tabRecord.parts = parts;
    tabRecord.target = undefined;
    tabRecord.explicit = explicit;
    // Written only once the plan is known (a scan that failed before keeps the older state) and only while this
    // is the newest scan of the tab, so it never writes the parts of another page. A rescan (`only`) writes
    // nothing here: sendChanged writes its merged parts, so a stopped rescan keeps the stored done and failed parts.
    const generation = sessionGeneration;
    const persistScan = (): Promise<void> =>
      only === undefined && parts.length > 0 && records.get(tabId)?.parts === parts
        ? records.persistState(tabId, pageKey, generation).catch(() => undefined)
        : Promise.resolve();
    const record = (event: ScanChunkEvent): void => {
      parts[event.chunkId] = partOf(event);
      if (event.target !== undefined) tabRecord.target = event.target;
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
      tabRecord.target = { areaId: result.areaId, topicId: result.topicId, area: result.area, topic: result.topic };
    }
    // A scan stopped halfway still leaves its finished parts stored.
    await persistScan();
    return "error" in result ? result : { ...result, secretBlocks: page.secretBlocks };
  };

  /** The changed-part sends of the watched page: the automatic rescan, the approval send and their helpers. */
  const parts = createChangedParts({
    api,
    tokens,
    blocked,
    area,
    runningCancels,
    reportRescan,
    onChangedPartsWaiting,
    records,
    watched: () => watched,
    scanBlocks,
    restoreForSend: () => restore.restoreActive((tabId, pageKey) => restore.restoreWatched(tabId, pageKey)),
    onPendingRescan: (tabId) => {
      rescanOnce(tabId).catch(() => undefined);
    },
  });

  /** One rescan, single-flight (see singleFlight): none while blocked. */
  const rescanOnce = async (tabId: number): Promise<void> => {
    if (blocked?.()) return;
    const current = watched;
    if (!current || current.tabId !== tabId) return;
    if (current.running) {
      current.pending = true;
      return;
    }
    await parts.singleFlight(current, () => parts.scanWatched(current)).catch(() => undefined);
  };

  /** Arms the rescan watch of a tab's page over `first`; the caller sets the counts the scan starts with. */
  const armWatch = (params: ArmWatchParams): void => {
    const { tabId, pageKey, first, explicit, blockIds, textHash, sentSinceApproval, sentChunkIds, sendsHeld } = params;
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

  /** The stored-scan restores: the watched restore, the restore-and-check and the read-only part states. */
  const restore = createScanRestore({
    api,
    tokens,
    clientFor,
    blocked,
    loadBlocked,
    scanState,
    area,
    scanningPages,
    records,
    watched: () => watched,
    armWatch,
    scanWatched: parts.scanWatched,
    singleFlight: parts.singleFlight,
  });

  const retryChunk = async (
    session: Session,
    chunkId: number,
    reporterFor: (watched: WatchedScan) => (event: ScanChunkEvent) => void,
    signal?: AbortSignal,
  ): Promise<ScanChunkEvent | ConceptScanError> => {
    // After a stopped background process nothing is watched: restore and check the active tab's page first.
    if (watched === undefined) {
      await restore.restoreActive(async (tabId, pageKey) => {
        if (!stoppedTabs.has(tabId)) await restore.restoreAndCheck(tabId, pageKey);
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
      records.ensure(current.tabId).parts[chunkId] = partOf(event);
      await records.persistState(current.tabId, current.pageKey, current.generation).catch(() => undefined);
    }
    // The final event reports after the merge: its highlights then hold the new blocks, not the old ones.
    reporterFor(snapshotOf(current))(event);
    return cancelled ? { error: SCAN_CANCELLED, cancelled: true } : event;
  };

  const startRescan = (tabId: number, pageKey: string, first: ConceptScanResult, explicit = false): void => {
    // A scan the person started (or approved) starts the count again; an automatic scan of the same page keeps it.
    const previous = watched;
    const keepsCount = !explicit && previous?.tabId === tabId && previous.pageKey === pageKey;
    const tabRecord = records.ensure(tabId);
    tabRecord.explicit = explicit;
    tabRecord.parts = (first.chunks ?? []).map(partOf);
    armWatch({
      tabId,
      pageKey,
      first,
      explicit,
      blockIds: records.get(tabId)?.blockIds ?? [],
      textHash: records.get(tabId)?.textHash,
      sentSinceApproval: keepsCount ? previous.sentSinceApproval : 0,
      sentChunkIds: keepsCount ? [...previous.sentChunkIds] : [],
      sendsHeld: false,
    });
    void records.persistState(tabId, pageKey, sessionGeneration).catch(() => undefined);
  };

  return {
    scanBlocks,
    retryChunk,
    startRescan,
    stopRescan,
    endSession,
    scanChangedParts: parts.scanChangedParts,
    restoreAndCheck: restore.restoreAndCheck,
    partStatesOf: restore.partStatesOf,
    current: () => (watched ? snapshotOf(watched) : undefined),
    pageMutated(tabId) {
      const onMutation = mutationHandlers.get(tabId);
      if (onMutation !== undefined) {
        onMutation();
      } else if (watched === undefined && scanState !== undefined && !stoppedTabs.has(tabId)) {
        void restore.restoreActive(async (activeId, pageKey) => {
          if (activeId === tabId) await restore.restoreAndCheck(tabId, pageKey);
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
