import {
  extractedChunks,
  NOT_PICKED_SKIP_REASON,
  UNSEEN_SKIP_REASON,
  type ConceptScanError,
  type ConceptScanResult,
  type ScanChunkEvent,
} from "./conceptScan";
import type { GraphPageOut, GraphTopicOut } from "./coreClient";
import { scanEnded, startsScan, type PanelReply, type ScanPageInfo, type ScanProgressMessage } from "./messages";
import { isScanStatePart } from "./scanStateStore";
import {
  createRowLoader,
  isScanPageInfo,
  keepAcceptedStates,
  readPageStates,
  type PageStates,
  type RowLoadResult,
  type RowsClient,
} from "./sidepanelRows";
import type { PanelHandlers } from "./types";
import { loadEngineMissing } from "./engineStatus";
import { clearResolvedFatal, scanFatalOf } from "./scanFatal";
import type { JobEnd, PanelState, PanelStatus, ScanFailure, ScanLeftOut, ScanProgress } from "./sidepanelState";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { StorageArea } from "./tokenStore";
import { completeFirstRunStep } from "./firstRun";
import { loadLastScanUse, scanUsageOf } from "./scanUsage";
import { loadModelPrices } from "./prices";
import { hasFailureCopy, isPageRefusal, providerOutcomes } from "./ui/failureMessages";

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

/**
 * Shows the strip of a restored scan: its stored parts, when at least one part failed and no scan runs now.
 * A running scan keeps its own strip (a waiting or running part means one runs), and a scan with no failed part
 * shows none. `parts` comes from a runtime reply: anything but a list of stored parts is ignored. Returns true
 * when it set the strip.
 */
function restoredStrip(state: PanelState, parts: unknown): boolean {
  if (!Array.isArray(parts) || !parts.every(isScanStatePart) || state.scan?.running === true) return false;
  if (parts.some((part) => part.state === "waiting" || part.state === "running")) return false;
  if (!parts.some((part) => part.state === "failed")) return false;
  const total = parts.length;
  const chunks = parts.map((part, index) => ({
    chunkId: part.chunkId,
    state: part.state,
    ...(part.state === "skipped" ? {} : { position: index + 1 }),
    total,
    ...(part.code === undefined ? {} : { failedCode: part.code }),
  }));
  state.scan = { running: false, chunks };
  return true;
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

/** The active page's scan fields, or null when the background knows no page. */
async function readScanPage(api: Pick<PanelChromeLike, "runtime">): Promise<ScanPageInfo | null> {
  try {
    const reply = await api.runtime.sendMessage({ type: "panel:scanPage" });
    return reply.ok && isScanPageInfo(reply.data) ? reply.data : null;
  } catch {
    return null;
  }
}

/**
 * Re-reads the last scan's record into the Scan tab line. The line shows only for the page the panel shows, and
 * not while a scan runs: a scan that starts during the reads owns the line, so the reads then set nothing.
 */
export async function refreshScanUsage(
  api: Pick<PanelChromeLike, "runtime">,
  area: StorageArea | undefined,
  state: PanelState,
  draw: () => void,
): Promise<void> {
  if (area === undefined) return;
  const page = await readScanPage(api);
  const record = await loadLastScanUse(area).catch(() => undefined);
  const edits = await loadModelPrices(area).catch(() => ({}));
  if (state.status.kind === "scanning") return;
  const shown = page !== null && record !== undefined && record.pageKey === page.pageKey;
  state.scanUsage = shown ? scanUsageOf(record, edits) : undefined;
  draw();
}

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
  /** True while exam mode hides the stored rows: no row load runs. */
  const examOn = (): boolean => state.examMode === true || state.examReadFailed === true;

  /**
   * Stores a scan reply: idle on a result, the error status on a failure. A result with extracted blocks
   * also marks the first-page step of a running first run done, so Today and later panel opens show it.
   */
  const applyScanReply = async (reply: PanelReply): Promise<void> => {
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
        // A finished scan puts its page on screen: the first-page step is done here too, not only when rows load.
        if (data.blocks.length > 0) await recordFirstPage();
      } else {
        state.status = { kind: "error", reason: "failed" };
      }
    } else {
      state.status = { kind: "error", reason: scanErrorReason(reply) };
    }
  };

  /** The coalescing loader of the stored page rows: one load in flight, at most one waiting. */
  const rowLoader = createRowLoader({ api, state, draw, graph, examOn, onConcepts: () => recordFirstPage() });

  /** A page with concepts is on screen: the first-page step of a running first run is done. */
  const recordFirstPage = async (): Promise<void> => {
    if (area !== undefined && state.firstRun != null) state.firstRun = await completeFirstRunStep(area, "firstPage");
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
    if (scan === undefined || scan.panelOwned === true || rowLoader.pending() !== null) return;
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
    const load = message.state === "done" ? rowLoader.queue() : rowLoader.pending();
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
    const statesBefore = state.conceptStates;
    const page = await readScanPage(api);
    const pageKey = page?.pageKey ?? null;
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
      // A failed marks read leaves the states and definitions as they are.
      if (stored.pageStates !== null) {
        state.conceptStates = keepAcceptedStates(
          stored.pageStates.conceptStates,
          statesBefore,
          state.conceptStates,
        );
        state.definitions = stored.pageStates.definitions;
      }
      // A stored page has concepts (readStoredGraph returns null otherwise).
      await recordFirstPage();
    }
    const restored = restoredStrip(state, page?.parts);
    // A late read with nothing to show or to clear must not redraw an open screen.
    if (stored !== null || wasLoading || restored) draw();
  };

  /**
   * The page's stored graph and topic tree, or null when the page has no stored concepts. `pageStates` is
   * null when the marks read fails: the graph still shows.
   */
  const readStoredGraph = async (
    client: RowsClient,
    pageKey: string,
  ): Promise<{
    graphPage: GraphPageOut;
    graphTopics: GraphTopicOut[];
    pageStates: PageStates | null;
  } | null> => {
    try {
      const topics = client.graphTopics().catch(() => []);
      const graphPage = await client.graphPage(pageKey);
      const pageStates = await readPageStates(client, pageKey).catch(() => null);
      return { graphPage, graphTopics: await topics, pageStates };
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
      state.conceptStates = undefined;
      state.definitions = undefined;
      // The left-out lines and fatal failure of an earlier scan go too: this scan's reply sets their own.
      clearScanReadState(state);
      // The loading line of an earlier read goes too.
      state.graphLoading = false;
      // The usage line of an earlier scan goes too: this scan's line appears once it has ended.
      state.scanUsage = undefined;
      const strip = state.stripRun;
      draw();
      try {
        await applyScanReply(await api.runtime.sendMessage({ type: "panel:scanConcepts" }));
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
      const rows = statusNow === "idle" && !nothingStored ? await rowLoader.queue() : ("skipped" as const);
      endScan(strip, rows);
      await refreshScanUsage(api, area, state, draw);
      draw();
    },

    onScanStop() {
      // Stop sets the scan to Stopped in one step: running off and stopped on, in one assignment.
      if (state.scan !== undefined) {
        const cancelledScanIds = state.scan.scanId === undefined ? [] : [state.scan.scanId];
        state.scan = { ...state.scan, running: false, stopped: true, cancelledScanIds };
      }
      // Stop loads what is stored.
      void rowLoader.queue();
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
          const rows = await rowLoader.queue();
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
