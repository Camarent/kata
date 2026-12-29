import type { ChromeLike, PageRefusal } from "./messages";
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
import { SCAN_CANCELLED } from "./config";
import { cancelMatchJobs, jobFailureFields } from "./conceptScanJobs";
import { UNCHANGED_SKIP_REASON } from "./conceptScanPlan";
import { readPage, type PageRead } from "./pageRead";
import { userTab } from "./panelFallback";
import { createRescanner, mergeMarks, type Rescanner } from "./rescan";
import { createScanSlots } from "./scanSlots";
import type { ScannedPageStore } from "./scannedPages";
import type { TokenStore } from "./tokenStore";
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
  /** Cancels of the running scans; a rescan registers its own so a Stop reaches it. Default: a set nothing reads. */
  runningCancels?: Set<() => void>;
  /** Remembers the skipped blocks of each scanned page. Default: none, so every chunk of a repeat scan runs. */
  pages?: ScannedPageStore;
  /** Starts the chunk report of a rescan of `tabId`, shown over the highlights of `shown`; `end` closes it. Default: none. */
  reportRescan?(tabId: number, shown: ConceptScanResult): { onChunk(event: ScanChunkEvent): void; end(): void };
}

/** The concept scan of a page and the rescan that follows it. */
interface ConceptScanner {
  /**
   * Runs the concept scan over the blocks of a page already read; `onChunk` gets every chunk event. With `only`,
   * just the blocks with those ids are extracted; the others are skipped as unchanged.
   */
  scanBlocks(
    session: Session,
    tabId: number,
    pageKey: string,
    page: PageRead,
    signal?: AbortSignal,
    onChunk?: (event: ScanChunkEvent) => void,
    only?: ReadonlySet<string>,
  ): Promise<ScanPageResult | ConceptScanError>;
  /** Watches the page of `tabId` and rescans it on change, keeping `first` as the last result. */
  startRescan(tabId: number, pageKey: string, first: ConceptScanResult, explicit?: boolean): void;
  /** Stops the rescan in progress, if any. */
  stopRescan(): void;
  /**
   * Runs one chunk of the watched scan again. Checks that the active tab still shows the watched page with the
   * same number of blocks; else an error. Reports `running`, then `done` or `failed` through the reporter that
   * `reporterFor` makes for the watched page, updates the watched result and returns the final event.
   * An error when nothing is watched.
   */
  retryChunk(
    session: Session,
    chunkId: number,
    reporterFor: (watched: WatchedScan) => (event: ScanChunkEvent) => void,
    signal?: AbortSignal,
  ): Promise<ScanChunkEvent | ConceptScanError>;
  /** The watched page, its tab and its last merged result (scan plus rescans), or undefined when nothing is watched. */
  current(): WatchedScan | undefined;
  /** A watched page changed in the DOM: restarts the rescan debounce for that tab. */
  pageMutated(tabId: number): void;
  /**
   * Stops the rescan when the watched tab navigates away. With `url`, a change to the same page (another fragment)
   * keeps the rescan; an unparsable url counts as another page.
   */
  tabNavigated(tabId: number, url?: string): void;
}

/** Builds the concept scanner over the chrome tabs API, the token store and the core client factory. */
export function createConceptScanner(deps: ConceptScannerDeps): ConceptScanner {
  const { api, tokens, clientFor, pollMs, maxWaitMs, blocked, runningCancels = new Set<() => void>(), pages, reportRescan } = deps;
  // One slot set over all scans and rescans: the page of the active tab gets the next free slot.
  const slots = createScanSlots(SCAN_EXTRACT_WINDOW, async () => (await userTab(api))?.id);

  /**
   * The rescan in progress: its tab, page key, last merged result, stop function, and the single-flight flags:
   * `running` while a scan is unresolved, `pending` when a trigger arrived during that scan.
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
        running: boolean;
        pending: boolean;
      }
    | undefined;
  /** Mutation callbacks of the watched pages, by tab id. */
  const mutationHandlers = new Map<number, () => void>();
  /** Page block ids of the last scan of each tab; index = chunk id. A chunk's blocks carry its page block id. */
  const blockIdsByTab = new Map<number, string[]>();
  /** Text hash of the last scan of each tab (see textHashOf). */
  const textHashByTab = new Map<number, string>();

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
    watched?.rescanner.stop();
    watched = undefined;
    cancelRetryMatchJobs();
  };

  /** Runs the concept scan over the blocks of a page read from `tabId` and remembers their block ids and text hash. */
  const scanBlocks = (
    session: Session,
    tabId: number,
    pageKey: string,
    page: PageRead,
    signal?: AbortSignal,
    onChunk?: (event: ScanChunkEvent) => void,
    only?: ReadonlySet<string>,
  ): Promise<ScanPageResult | ConceptScanError> => {
    const { blocks } = page;
    blockIdsByTab.set(
      tabId,
      blocks.map((block) => block.id),
    );
    textHashByTab.set(tabId, textHashOf(blocks.map((block) => block.text)));
    const slot = <T>(job: () => Promise<T>): Promise<T> => slots.run(tabId, job, signal);
    return runConceptScan(clientFor(session), { pageKey, url: page.url, title: page.title, blocks }, { pollMs, maxWaitMs, signal, onChunk, pages, slot, only }).then(
      (result) => ("error" in result ? result : { ...result, secretBlocks: page.secretBlocks }));
  };

  const retryChunk = async (
    session: Session,
    chunkId: number,
    reporterFor: (watched: WatchedScan) => (event: ScanChunkEvent) => void,
    signal?: AbortSignal,
  ): Promise<ScanChunkEvent | ConceptScanError> => {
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
    }
    // The final event reports after the merge: its highlights then hold the new blocks, not the old ones.
    reporterFor(snapshotOf(current))(event);
    return cancelled ? { error: SCAN_CANCELLED, cancelled: true } : event;
  };

  /** One scan of the watched page; keeps the states known before. A page with the same block texts queues no job. */
  const scanWatched = async (current: NonNullable<typeof watched>): Promise<void> => {
    const session = await tokens.loadSession();
    if (!session) return;
    // A refused page keeps the last good result: a rescan sends no core request for it.
    const read = await readPage(api, current.tabId, {
      explicit: current.explicit,
    });
    if (read.kind === "refused") return;
    // A page that reports another address (in-page navigation) is not the watched page: its blocks stay out.
    if (!isSamePage(read.page.url, current.pageKey)) return;
    const { blocks } = read.page;
    const textHash = textHashOf(blocks.map((block) => block.text));
    if (textHash === current.textHash) return;
    // Registered so Stop cancels the rescan's jobs; an aborted rescan returns an error and keeps the last good result.
    // Stop also clears `pending`: the aborted rescan must not run again and queue jobs the Stop never cancelled.
    const controller = new AbortController();
    const cancel = (): void => {
      current.pending = false;
      controller.abort();
    };
    runningCancels.add(cancel);
    // Only the blocks the last scan did not have are extracted: a changed text has a new block id, a moved block keeps its id.
    const lastIds = new Set(current.blockIds);
    const changed = new Set(blocks.map((block) => block.id).filter((id) => !lastIds.has(id)));
    const report = reportRescan?.(current.tabId, current.last);
    let next: ConceptScanResult | ConceptScanError;
    try {
      next = await scanBlocks(session, current.tabId, current.pageKey, read.page, controller.signal, report?.onChunk, changed);
    } finally {
      report?.end();
      runningCancels.delete(cancel);
    }
    if ("error" in next || watched !== current) return;
    const fresh = blockIdsByTab.get(current.tabId);
    const kept = fresh ? keptBlockIds(fresh, current.blockIds, next) : current.blockIds;
    current.last = mergeScanResult(current.last, next, kept, current.blockIds);
    current.blockIds = kept;
    current.textHash = textHash;
  };

  /**
   * One rescan, single-flight: a trigger during a running scan only sets `pending`. When the scan ends (also a
   * failed one), one trailing rescan runs if `pending` is set, the watched page is still the same and not blocked.
   */
  const rescanOnce = async (tabId: number): Promise<void> => {
    if (blocked?.()) return;
    const current = watched;
    if (!current || current.tabId !== tabId) return;
    if (current.running) {
      current.pending = true;
      return;
    }
    current.running = true;
    await scanWatched(current).catch(() => undefined);
    current.running = false;
    if (current.pending && watched === current) {
      current.pending = false;
      await rescanOnce(tabId);
    }
  };

  const startRescan = (tabId: number, pageKey: string, first: ConceptScanResult, explicit = false): void => {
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
      tabId,
      pageKey,
      last: first,
      explicit,
      blockIds: blockIdsByTab.get(tabId) ?? [],
      textHash: textHashByTab.get(tabId),
      rescanner,
      running: false,
      pending: false,
    };
  };

  return {
    scanBlocks,
    retryChunk,
    startRescan,
    stopRescan,
    current: () => (watched ? snapshotOf(watched) : undefined),
    pageMutated(tabId) {
      mutationHandlers.get(tabId)?.();
    },
    tabNavigated(tabId, url) {
      if (watched?.tabId !== tabId) return;
      if (url !== undefined && isSamePage(url, watched.pageKey)) return;
      stopRescan();
    },
  };
}
