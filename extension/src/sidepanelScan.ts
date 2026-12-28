import {
  extractedChunks,
  NOT_PICKED_SKIP_REASON,
  UNSEEN_SKIP_REASON,
  type ConceptScanError,
  type ConceptScanResult,
  type ScanChunkEvent,
} from "./conceptScan";
import { CoreHttpError, type CoreClient, type GraphPageOut, type GraphTopicOut } from "./coreClient";
import { scanEnded, startsScan, type PanelReply, type ScanPageInfo, type ScanProgressMessage } from "./messages";
import type { PanelHandlers } from "./types";
import { loadEngineMissing } from "./engineStatus";
import { clearResolvedFatal, scanFatalOf } from "./scanFatal";
import type { JobEnd, PanelState, PanelStatus, ScanFailure, ScanLeftOut, ScanProgress } from "./sidepanelState";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { StorageArea } from "./tokenStore";
import { loadScanUsage, scanUsageSince } from "./scanUsage";
import { hasFailureCopy, isPageRefusal, providerOutcomes } from "./ui/failureMessages";

/** The core calls the stored page rows are read through. */
type RowsClient = Pick<CoreClient, "graphPage" | "graphTopics">;

/** HTTP statuses the core answers when the stored sign-in is missing or expired. */
const AUTH_STATUSES = [401, 403];

/** Class name of a scan error: the backend carries no class name, so every scan error is an Error. */
const SCAN_ERROR_NAME = "Error";

/** Error reason of a refused scan: timeout or auth when the reply says so, else failed. */
function scanErrorReason(reply: { status?: number; code?: string }): "timeout" | "auth" | "failed" {
  if (reply.code === "timeout") return "timeout";
  if (reply.status !== undefined && AUTH_STATUSES.includes(reply.status)) return "auth";
  return "failed";
}

/** Error reason of a scan the backend ended with `{ error }`: a timeout names itself, anything else fails. */
function resultErrorReason(result: ConceptScanError): "timeout" | "failed" {
  return result.error === "timed out" ? "timeout" : "failed";
}

/**
 * The failed job's code, provider outcomes, id and failure time of a scan error. A scan error with no code,
 * or a code with no copy, carries its error text as the error, so the copyable details can show it.
 */
function failureOf(error: ConceptScanError): { failure?: ScanFailure } {
  const showError = error.code === undefined || !hasFailureCopy(error.code);
  return {
    failure: {
      ...(error.code === undefined ? {} : { code: error.code }),
      ...(showError ? { error: { name: SCAN_ERROR_NAME, message: error.error } } : {}),
      detail: providerOutcomes(error.detail ?? []),
      ...(error.jobId === undefined ? {} : { jobId: error.jobId }),
      ...(error.time === undefined ? {} : { time: error.time }),
    },
  };
}

/**
 * The failure of a scan whose request threw: no code and no outcomes, and the thrown error as the error, so the
 * copyable details show its name and message. A value that is not an Error is shown as its text.
 */
function thrownFailureOf(err: unknown): ScanFailure {
  const error = err instanceof Error ? { name: err.name, message: err.message } : { name: SCAN_ERROR_NAME, message: String(err) };
  return { error, detail: [] };
}

/** True when the reply data is a scan error (`{ error }`), not a result. */
function isScanError(data: unknown): data is ConceptScanError {
  return typeof data === "object" && data !== null && typeof (data as ConceptScanError).error === "string";
}

/** True when the reply data is a finished concept scan result. */
function isScanResult(data: unknown): data is ConceptScanResult {
  if (typeof data !== "object" || data === null) return false;
  const result = data as Partial<ConceptScanResult>;
  return typeof result.topicId === "number" && Array.isArray(result.blocks);
}

/** True when the reply data is one chunk's final event (a retry's outcome). */
function isChunkEvent(data: unknown): data is ScanChunkEvent {
  if (typeof data !== "object" || data === null) return false;
  const event = data as Partial<ScanChunkEvent>;
  return typeof event.chunkId === "number" && typeof event.state === "string";
}

/** The scan ids a `panel:scanCancel` reply names: none when the reply carries none. */
function cancelledScanIdsOf(reply: unknown): ReadonlyArray<string> {
  if (typeof reply !== "object" || reply === null || !("data" in reply)) return [];
  const data = reply.data;
  if (typeof data !== "object" || data === null || !("scanIds" in data)) return [];
  return Array.isArray(data.scanIds) ? data.scanIds.filter((id): id is string => typeof id === "string") : [];
}

/**
 * True when a progress event may belong to the held (stopped) scan: an id-less event always does, and an event
 * with an id does when Stop cancelled that id. An event whose id Stop did not cancel is a new run's and opens its
 * own strip, so a stopped strip with no id (Stop came before its first event) holds only id-less events until
 * the cancel reply names the run.
 */
function belongsToHeldScan(scan: ScanProgress | undefined, message: ScanProgressMessage): boolean {
  if (message.scanId === undefined) return true;
  return scan?.cancelledScanIds?.includes(message.scanId) === true;
}

/**
 * Clears the read state of an earlier scan: its left-out lines and its fatal failure. A new strip starts with none.
 * It also counts up `stripRun`, so row loads and strip ends of the earlier scan are stale from here.
 */
export function clearScanReadState(state: PanelState): void {
  state.stripRun = (state.stripRun ?? 0) + 1;
  state.scanLeftOut = undefined;
  state.scanFatal = undefined;
  state.rowsLoadFailed = false;
}

/**
 * Applies one `scan:progress` message to the panel state: the latest state per chunk wins, in arrival
 * order, so the strip follows the scan while it runs. The strip follows any scan of the active tab,
 * whether the panel or the float started it: a waiting event that starts a new scan opens a new strip.
 * Ending the strip at the last final chunk is the progress handler's job (onScanProgress), so the rows
 * of the last done part load first.
 */
export function applyScanProgress(state: PanelState, message: ScanProgressMessage): void {
  if (state.status.kind !== "scanning") {
    const known = new Map((state.scan?.chunks ?? []).map((chunk) => [chunk.chunkId, chunk.state] as const));
    // A stopped scan stays stopped: its late waiting events never open a new strip over it. A waiting event of
    // another scan run (another scan id) is a new scan and does open one.
    const held = state.scan?.stopped === true && belongsToHeldScan(state.scan, message);
    if (!held && startsScan(message, known, message.total)) {
      clearScanReadState(state);
      state.scan = { running: true, chunks: [], ...(message.scanId === undefined ? {} : { scanId: message.scanId }) };
    } else if (state.scan === undefined || !state.scan.running) {
      // No scan the panel knows is running: a stale event of an ended scan changes nothing.
      return;
    }
  }
  const scan = state.scan ?? { running: true, chunks: [] };
  const chunks = scan.chunks.filter((chunk) => chunk.chunkId !== message.chunkId);
  chunks.push({
    chunkId: message.chunkId,
    state: message.state,
    total: message.total,
    ...(message.position === undefined ? {} : { position: message.position }),
    ...(message.provider === undefined ? {} : { provider: message.provider }),
    ...(message.model === undefined ? {} : { model: message.model }),
    ...(message.failedCode === undefined ? {} : { failedCode: message.failedCode }),
    ...(message.failedDetail === undefined ? {} : { failedDetail: message.failedDetail }),
  });
  // The spread keeps `stopped`: a Stop before this event stays on the strip. The strip takes the scan id of its first event.
  const scanId = scan.scanId ?? message.scanId;
  state.scan = { ...scan, chunks, ...(scanId === undefined ? {} : { scanId }) };
  // A chunk that failed with a fatal reason sets the scan's fatal failure: the scan shows its failure.
  const fatal = message.state === "failed" ? scanFatalOf(message.failedCode, message.failedDetail) : undefined;
  if (fatal !== undefined) state.scanFatal = fatal;
}

/**
 * Reconciles the strip's chunks with a finished scan result's chunk states. The scan reply and the
 * `scan:progress` broadcasts travel as separate runtime messages, so the reply can land before the
 * last progress events; a late event of an ended scan is dropped, and without this the strip would
 * stay on the last chunk that arrived. The result's states are the authoritative end of the strip:
 * index and total come from the chunk id and the chunk count, provider and model stay where an
 * arrived progress event carried them.
 */
function applyResultChunks(state: PanelState, result: ConceptScanResult): void {
  const scan = state.scan;
  if (scan === undefined) return;
  const extracted = extractedChunks(result.chunks);
  const total = extracted.length;
  const chunks = result.chunks.map((status) => {
    const seen = scan.chunks.find((chunk) => chunk.chunkId === status.chunkId);
    const place = extracted.findIndex((chunk) => chunk.chunkId === status.chunkId) + 1;
    const position = seen?.position ?? (status.state === "skipped" ? undefined : place);
    return {
      chunkId: status.chunkId,
      state: status.state,
      ...(position === undefined ? {} : { position }),
      total: seen?.total ?? total,
      ...(seen?.provider === undefined ? {} : { provider: seen.provider }),
      ...(seen?.model === undefined ? {} : { model: seen.model }),
      ...(status.code === undefined ? {} : { failedCode: status.code }),
      ...(status.detail === undefined ? {} : { failedDetail: status.detail }),
    };
  });
  state.scan = { ...scan, chunks };
  const fatal = result.chunks.map((status) => scanFatalOf(status.code, status.detail)).find((failure) => failure !== undefined);
  if (fatal !== undefined) state.scanFatal = fatal;
}

/**
 * The parts a finished scan left out: the result's unreadable answer lines, its secret-filtered blocks
 * (the page read adds them to the result) and its skipped chunks split by the reason the scan gave.
 */
export function leftOutOf(result: ConceptScanResult & { secretBlocks?: number }): ScanLeftOut {
  const skipped = result.chunks.filter((chunk) => chunk.state === "skipped");
  return {
    secretBlocks: result.secretBlocks ?? 0,
    badLines: result.badLines,
    unseen: skipped.filter((chunk) => chunk.reason === UNSEEN_SKIP_REASON).length,
    notPicked: skipped.filter((chunk) => chunk.reason === NOT_PICKED_SKIP_REASON).length,
  };
}

/** Outcome of the scan that just ended: failed on an error status or any failed chunk, else done. */
function scanOutcome(state: PanelState): JobEnd["outcome"] {
  const failedChunk = state.scan?.chunks.some((chunk) => chunk.state === "failed") ?? false;
  return state.status.kind === "error" || failedChunk ? "failed" : "done";
}

/**
 * Reads the engine note the last job stored, for the failed-chunk rows. Without a failed chunk the note
 * is cleared, so an old note never reaches a row. No area (tests that never store a note): nothing is read.
 */
async function refreshEngineMissing(area: StorageArea | undefined, state: PanelState): Promise<void> {
  if (area === undefined) return;
  const anyFailed = state.scan?.chunks.some((chunk) => chunk.state === "failed") ?? false;
  state.engineMissing = anyFailed ? await loadEngineMissing(area) : null;
}

/** True when the reply data carries the active page's fields. */
function isScanPageInfo(data: unknown): data is ScanPageInfo {
  if (typeof data !== "object" || data === null) return false;
  const page = data as Partial<ScanPageInfo>;
  return (
    typeof page.pageKey === "string" &&
    typeof page.url === "string" &&
    typeof page.title === "string" &&
    typeof page.text === "string"
  );
}

/** Outcome of one stored-rows load: rows loaded, the load failed (the rows shown stay), or nothing was read. */
type RowLoadResult = "loaded" | "failed" | "skipped";

/** The scan handlers of the Scan tab: chunk scan, its strip actions, all over the panel state. */
export function scanHandlers(deps: {
  api: Pick<PanelChromeLike, "runtime">;
  /** The local storage area where the engine note is kept; absent in tests that never store one. */
  area?: StorageArea;
  state: PanelState;
  draw: () => void;
  /**
   * Stored-rows wiring: the core client factory (null when signed out, then no rows are read) for the
   * page rows and topic tree. Absent in tests that never read rows.
   */
  graph?: {
    client: () => RowsClient | null;
  };
}): Required<
  Pick<PanelHandlers, "onScan" | "onScanStop" | "onScanRetryChunk" | "loadStoredGraph" | "onScanProgress">
> {
  const { api, area, state, draw, graph } = deps;

  /** Counter of stored-graph loads on panel open: only the latest one writes the state. */
  let storedRun = 0;
  /** Count of started scans: only the latest one shows its usage line. A stored-rows load does not count. */
  let scanRun = 0;
  /** One row load in flight; null when none runs. */
  let rowsInFlight: Promise<RowLoadResult> | null = null;
  /** The single waiting row load behind the in-flight one; null when none waits. */
  let rowsWaiting: Promise<RowLoadResult> | null = null;

  /** True while exam mode hides the stored rows: no row load runs. */
  const examOn = (): boolean => state.examMode === true || state.examReadFailed === true;

  /** Stores a scan reply: idle on a result, the error status on a failure. */
  const applyScanReply = (reply: PanelReply): void => {
    state.scanLeftOut = undefined;
    if (reply.ok && reply.cancelled === true) {
      // A stopped scan is not an error: Stop already set the Stopped state, and its jobs line stays empty.
      state.status = { kind: "idle" };
    } else if (reply.ok) {
      const data: unknown = reply.data;
      if (isScanError(data)) {
        state.status = { kind: "error", reason: resultErrorReason(data), ...failureOf(data) };
      } else if (isScanResult(data)) {
        applyResultChunks(state, data);
        state.scanLeftOut = leftOutOf(data);
        state.status = { kind: "idle" };
      } else {
        state.status = { kind: "error", reason: "failed" };
      }
    } else {
      state.status = { kind: "error", reason: scanErrorReason(reply) };
    }
  };

  /**
   * Reads the stored page rows (the page's graph view and the topic tree) once. A load of an older scan (a
   * newer strip opened meanwhile) changes nothing. Exam mode reads nothing. A failed load keeps the rows
   * already shown.
   */
  const loadPageRows = async (): Promise<RowLoadResult> => {
    if (graph === undefined || examOn()) return "skipped";
    const strip = state.stripRun;
    let client: RowsClient | null = null;
    try {
      client = graph.client();
    } catch {
      return "failed";
    }
    if (client === null) return "skipped";
    let pageKey: string | null = null;
    try {
      const reply = await api.runtime.sendMessage({ type: "panel:scanPage" });
      // A refused page read fails the load; a reply without page fields means no page is known, which is no failure.
      if (!reply.ok) return "failed";
      pageKey = isScanPageInfo(reply.data) ? reply.data.pageKey : null;
    } catch {
      return "failed";
    }
    if (strip !== state.stripRun || examOn()) return "skipped";
    if (pageKey === null) return "skipped";
    try {
      const topics = client.graphTopics().catch(() => [] as GraphTopicOut[]);
      // A page with no stored graph answers 404 and loads as no concepts, as readStoredGraph reads it.
      const graphPage = await client.graphPage(pageKey).catch((err: unknown) => {
        if (err instanceof CoreHttpError && err.status === 404) return null;
        throw err;
      });
      const graphTopics = await topics;
      if (strip !== state.stripRun || examOn()) return "skipped";
      if (graphPage === null) {
        state.graph = null;
        state.graphTopics = [];
      } else {
        state.graph = graphPage;
        state.graphTopics = graphTopics;
      }
      draw();
      return "loaded";
    } catch {
      return "failed";
    }
  };

  /** Starts one row load and records it as the in-flight one. */
  const startRowLoad = (): Promise<RowLoadResult> => {
    const load = loadPageRows().finally(() => {
      if (rowsInFlight === load) rowsInFlight = null;
    });
    rowsInFlight = load;
    return load;
  };

  /**
   * Queues one row load through the coalescing loader: one load in flight and at most one more waiting.
   * The returned promise resolves with the result of a load that covers this request.
   */
  const queueRowLoad = (): Promise<RowLoadResult> => {
    if (rowsInFlight === null) return startRowLoad();
    if (rowsWaiting === null) {
      let settle!: (result: RowLoadResult) => void;
      const waiting = new Promise<RowLoadResult>((resolve) => {
        settle = resolve;
      });
      rowsWaiting = waiting;
      void rowsInFlight.then(() => {
        rowsWaiting = null;
        void startRowLoad().then(settle, () => settle("failed"));
      });
    }
    return rowsWaiting;
  };

  /** Records the ended scan for the jobs line: failed when the rows load or the scan failed, else done. */
  const recordScanEnd = (loadResult: RowLoadResult): void => {
    state.rowsLoadFailed = loadResult === "failed";
    state.lastJob = { kind: "scan", outcome: loadResult === "failed" ? "failed" : scanOutcome(state) };
  };

  /**
   * Ends the running strip of the scan `strip`: the strip and the jobs line read their outcome only after the
   * rows of the last done part loaded. A failed final load reads Failed and keeps the rows shown. A stopped
   * scan records nothing: Stop already shows Stopped.
   */
  const endScan = (strip: number | undefined, loadResult: RowLoadResult): void => {
    const scan = state.scan;
    if (strip !== state.stripRun || scan?.running !== true) return;
    state.scan = { ...scan, running: false };
    if (scan.stopped !== true) recordScanEnd(loadResult);
    draw();
  };

  /**
   * Ends a card-started strip once every planned chunk is final. The panel's own scan ends in onScan, after
   * its reply. While a newer row load is pending, that load's end does this.
   */
  const endScanIfFinal = (strip: number | undefined, loadResult: RowLoadResult): void => {
    const scan = state.scan;
    if (scan === undefined || scan.panelOwned === true || rowsInFlight !== null || rowsWaiting !== null) return;
    const total = Math.max(0, ...scan.chunks.map((chunk) => chunk.total));
    if (scanEnded(scan.chunks.map((chunk) => chunk.state), total)) endScan(strip, loadResult);
  };

  /**
   * One `scan:progress` event of the active tab, called by the panel's progress listener after
   * applyScanProgress: after each done chunk event the stored rows reload (through the coalescing loader),
   * and a card-started strip ends once the last part's rows loaded. A stale event of an ended scan changes nothing.
   */
  const onScanProgress = (message: ScanProgressMessage): void => {
    if (state.scan?.running !== true) return;
    const strip = state.stripRun;
    const load = message.state === "done" ? queueRowLoad() : (rowsWaiting ?? rowsInFlight);
    if (load === null) endScanIfFinal(strip, "skipped");
    else void load.then((result) => endScanIfFinal(strip, result));
  };

  /**
   * Reads the stored graph of the active page when the panel opens: the page key comes from panel:scanPage,
   * the graph and its topic tree from the core. Queues no job. The loading line shows during the read. An
   * unknown page or a refused read leaves the graph unset, so the Scan tab shows its empty copy. A read that
   * returns after a newer scan or read started changes nothing. In exam mode it reads nothing: the stored
   * answers of the page stay hidden.
   */
  const loadStoredGraph = async (): Promise<void> => {
    if (graph === undefined) return;
    // A call, not a direct test: exam mode can change across an await, which type narrowing does not see.
    // A failed exam-mode read counts as on: the stored answers stay hidden until a read succeeds.
    if (examOn()) return;
    const client = graph.client();
    if (client === null) return;
    const run = ++storedRun;
    const strip = state.stripRun;
    const pageKey = await readPageKey();
    // Exam mode may have turned on during the read: the stored answers stay hidden.
    if (examOn()) return;
    // The loading line shows only once there is a page to read: a panel over no page is not redrawn.
    if (pageKey !== null && run === storedRun && strip === state.stripRun) {
      state.graphLoading = true;
      draw();
    }
    const stored = pageKey === null ? null : await readStoredGraph(client, pageKey);
    if (run !== storedRun || examOn()) return;
    // The read is the latest run: it clears the loading line, since a newer load skips its own clear.
    const wasLoading = state.graphLoading === true;
    state.graphLoading = false;
    // A newer scan owns the rows: this read only clears its own loading line.
    if (strip !== state.stripRun) {
      if (wasLoading) draw();
      return;
    }
    if (stored !== null) {
      state.graph = stored.graphPage;
      state.graphTopics = stored.graphTopics;
    }
    // A late read with nothing to show or to clear must not redraw an open screen.
    if (stored !== null || wasLoading) draw();
  };

  /** The page key of the active page, or null when the background knows no page. */
  const readPageKey = async (): Promise<string | null> => {
    try {
      const reply = await api.runtime.sendMessage({ type: "panel:scanPage" });
      return reply.ok && isScanPageInfo(reply.data) ? reply.data.pageKey : null;
    } catch {
      return null;
    }
  };

  /** The page's stored graph and topic tree, or null when the page has no stored concepts. */
  const readStoredGraph = async (
    client: RowsClient,
    pageKey: string,
  ): Promise<{ graphPage: GraphPageOut; graphTopics: GraphTopicOut[] } | null> => {
    try {
      const topics = client.graphTopics().catch(() => []);
      const graphPage = await client.graphPage(pageKey);
      return { graphPage, graphTopics: await topics };
    } catch {
      // A page with no stored graph answers 404 and reads as no concepts; the empty copy shows.
      return null;
    }
  };

  return {
    loadStoredGraph,

    onScanProgress,

    async onScan() {
      // A scan already in flight: the second click sends nothing.
      if (state.status.kind === "scanning") return;
      // A new job replaces the last one's Done or Failed: the jobs line shows only the job in flight.
      state.lastJob = null;
      state.status = { kind: "scanning" };
      state.scan = { running: true, chunks: [], panelOwned: true };
      // The rows of an earlier scan go too: this scan loads its own.
      state.graph = undefined;
      state.graphTopics = undefined;
      // The left-out lines and fatal failure of an earlier scan go too: this scan's reply sets their own.
      clearScanReadState(state);
      // The loading line of an earlier read goes too.
      state.graphLoading = false;
      // The usage line of an earlier scan goes too: this scan's line appears once it has ended.
      state.scanUsage = undefined;
      const strip = state.stripRun;
      // Both claimed before the first await: an earlier scan ending during it must not show its line.
      const usageRun = ++scanRun;
      // The usage totals before this scan; their difference after the rows load is this scan's usage.
      const usageStart = area === undefined ? null : await loadScanUsage(area).catch(() => null);
      draw();
      try {
        applyScanReply(await api.runtime.sendMessage({ type: "panel:scanConcepts" }));
      } catch (err) {
        state.status = { kind: "error", reason: "failed", failure: thrownFailureOf(err) };
      }
      await refreshEngineMissing(area, state);
      draw();
      // The rows of the finished scan load once more; the strip and the jobs line read their outcome after them.
      // The status is read through a cast: the assignment above narrowed `state.status`, the reply reset it.
      const statusNow = state.status.kind as PanelStatus["kind"];
      // Only a scan whose parts failed with none done stored nothing new to load.
      const chunks = state.scan?.chunks ?? [];
      const nothingStored = chunks.some((chunk) => chunk.state === "failed") && !chunks.some((chunk) => chunk.state === "done");
      const rows = statusNow === "idle" && !nothingStored ? await queueRowLoad() : ("skipped" as const);
      endScan(strip, rows);
      if (area !== undefined && usageStart !== null) {
        const usageEnd = await loadScanUsage(area).catch(() => null);
        // A newer scan owns the line: this scan's end shows nothing then. Checked after the rows load it may start in.
        if (usageEnd !== null && usageRun === scanRun) state.scanUsage = scanUsageSince(usageStart, usageEnd);
      }
      draw();
    },

    onScanStop() {
      // Stop sets the scan to Stopped in one step: running off and stopped on, in one assignment.
      if (state.scan !== undefined) {
        const cancelledScanIds = state.scan.scanId === undefined ? [] : [state.scan.scanId];
        state.scan = { ...state.scan, running: false, stopped: true, cancelledScanIds };
      }
      // Stop loads what is stored.
      void queueRowLoad();
      draw();
      void (async () => {
        // The cancel reply names the stopped runs: a strip stopped before its first event learns their ids here.
        const scanIds = cancelledScanIdsOf(await api.runtime.sendMessage({ type: "panel:scanCancel" }));
        const current = state.scan;
        if (scanIds.length === 0 || current === undefined) return;
        // A strip a late event opened before the reply still belongs to the stopped run when the reply names its id.
        const namesCurrent = current.scanId !== undefined && scanIds.includes(current.scanId);
        if (!namesCurrent && current.stopped !== true) return;
        const known = current.cancelledScanIds ?? [];
        const cancelledScanIds = [...new Set([...known, ...scanIds])];
        state.scan = {
          ...current,
          running: false,
          stopped: true,
          cancelledScanIds,
          ...(current.scanId === undefined ? { scanId: scanIds[0] } : {}),
        };
        draw();
      })();
    },

    async onScanRetryChunk(chunkId: number) {
      try {
        const reply = await api.runtime.sendMessage({ type: "panel:scanRetryChunk", chunkId });
        // A done retry marks the chunk done in the strip, so no Retry stays on it; a failed one keeps
        // the failed chunk (the progress listener marks the chunk again).
        if (reply.ok && isChunkEvent(reply.data) && reply.data.state === "done") {
          if (state.scan !== undefined) {
            const retriedId = reply.data.chunkId;
            const chunks = state.scan.chunks.map((chunk) =>
              chunk.chunkId === retriedId ? { ...chunk, state: "done" as const } : chunk,
            );
            state.scan = { ...state.scan, chunks };
          }
          // The retry event carries no left-out counts, so the earlier scan's line is hidden, not kept stale.
          state.scanLeftOut = undefined;
          // With the fatal failure cleared, the scan's failure copy is gone too.
          clearResolvedFatal(state);
          // A chunk retry that ends done reloads the stored rows; the panel's ended scan then reads its new outcome.
          const strip = state.stripRun;
          const rows = await queueRowLoad();
          const scan = state.scan;
          const ended = scan?.panelOwned === true && !scan.running && scan.stopped !== true;
          if (strip === state.stripRun && ended && state.status.kind === "idle" && state.scanFatal === undefined) recordScanEnd(rows);
        } else if (reply.ok && isScanError(reply.data) && reply.data.code !== undefined && isPageRefusal(reply.data.code)) {
          // A refused retry runs no chunk: its failed row names the refusal instead of staying empty.
          const refusal = reply.data.code;
          if (state.scan !== undefined) {
            const chunks = state.scan.chunks.map((chunk) =>
              chunk.chunkId === chunkId ? { ...chunk, state: "failed" as const, failedCode: refusal } : chunk,
            );
            state.scan = { ...state.scan, chunks };
          }
        }
      } catch {
        // A refused retry keeps the failed-chunk row; the owner can click Retry again.
      }
      await refreshEngineMissing(area, state);
      draw();
    },
  };
}
