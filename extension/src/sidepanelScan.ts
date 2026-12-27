import {
  extractedChunks,
  NOT_PICKED_SKIP_REASON,
  UNSEEN_SKIP_REASON,
  type ConceptScanError,
  type ConceptScanResult,
  type ScanChunkEvent,
} from "./conceptScan";
import type { CoreClient, GraphPageOut, GraphTopicOut, ModelhostFailureDetail } from "./coreClient";
import type { ScanGraphInput } from "./coreClientGraph";
import { isFatalReason } from "./fatalReason";
import { scanEnded, startsScan, type PanelReply, type ScanPageInfo, type ScanProgressMessage } from "./messages";
import type { PanelHandlers } from "./types";
import { loadEngineMissing } from "./engineStatus";
import { runGraphParts, splitGraphParts, startGraphRead, type GraphRead } from "./scanGraphParts";
import type { JobEnd, PanelState, ScanFailure, ScanLeftOut, ScanProgress } from "./sidepanelState";
import type { PanelChromeLike } from "./sidepanelBoot";
import { POLL_MS, SCAN_JOB_MAX_WAIT_MS } from "./config";
import type { StorageArea } from "./tokenStore";
import { loadScanUsage, scanUsageSince } from "./scanUsage";
import { hasFailureCopy, isPageRefusal, providerOutcomes } from "./ui/failureMessages";

/** The core calls a graph read makes on the panel's client. */
type GraphClient = Pick<CoreClient, "scanGraph" | "jobStatus" | "cancelJob" | "graphPage" | "graphTopics">;

/** The scan.graph part inputs of a page: its text split at blank lines, each part with its index and the total. */
function graphPartInputs(page: ScanPageInfo): ScanGraphInput[] {
  const texts = splitGraphParts(page.text);
  return texts.map((text, partIndex) => ({
    pageKey: page.pageKey,
    url: page.url,
    title: page.title,
    text,
    partIndex,
    partTotal: texts.length,
  }));
}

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

/** Clears the read state of an earlier scan: its left-out lines and its failed graph parts. A new strip starts with none. */
export function clearScanReadState(state: PanelState): void {
  state.scanLeftOut = undefined;
  state.graphPartFailures = undefined;
  state.scanFatal = undefined;
  state.fatalGraphParts = undefined;
}

/**
 * The fatal failure a stored code and detail make, or undefined when the code is absent or not a fatal reason.
 * The failure keeps the stored code and its provider outcomes.
 */
function scanFatalOf(code: string | undefined, detail: readonly ModelhostFailureDetail[] | undefined): ScanFailure | undefined {
  if (code === undefined || !isFatalReason(code)) return undefined;
  return { code, detail: providerOutcomes(detail ?? []) };
}

/** True while a chunk of the scan stays failed with a fatal reason. */
function fatalChunkLeft(state: PanelState): boolean {
  return (
    state.scan?.chunks.some((chunk) => chunk.state === "failed" && scanFatalOf(chunk.failedCode, chunk.failedDetail) !== undefined) ??
    false
  );
}

/** Clears the scan's fatal failure once no chunk and no graph part is left failed with a fatal reason. */
function clearResolvedFatal(state: PanelState): void {
  if (!fatalChunkLeft(state) && (state.fatalGraphParts ?? []).length === 0) state.scanFatal = undefined;
}

/**
 * Applies one `scan:progress` message to the panel state: the latest state per chunk wins, in arrival
 * order, so the strip follows the scan while it runs. The strip follows any scan of the active tab,
 * whether the panel or the float started it: a waiting event that starts a new scan opens a new strip, and a
 * chunk event that leaves every chunk final closes it (the strip then reads done).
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
  // A chunk that failed with a fatal reason sets the scan's fatal failure: the graph read of this scan is skipped.
  const fatal = message.state === "failed" ? scanFatalOf(message.failedCode, message.failedDetail) : undefined;
  if (fatal !== undefined) state.scanFatal = fatal;
  // A chunk event that leaves every chunk in a final state ends the scan: the strip then reads done. A scan the
  // panel started ends in onScan, after its graph read, so its last event leaves the strip running.
  if (state.scan.panelOwned !== true && scanEnded(chunks.map((chunk) => chunk.state), message.total)) {
    state.scan = { ...state.scan, running: false };
    state.lastJob = { kind: "scan", outcome: scanOutcome(state) };
  }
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

/** Records the scan that just ended for the jobs line. */
function recordScanEnd(state: PanelState): void {
  state.lastJob = { kind: "scan", outcome: scanOutcome(state) };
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

/** True when the reply data carries the active page's fields for a scan.graph job. */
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

/** The scan handlers of the Scan tab: chunk scan, its strip actions, all over the panel state. */
export function scanHandlers(deps: {
  api: Pick<PanelChromeLike, "runtime">;
  /** The local storage area where the engine note is kept; absent in tests that never store one. */
  area?: StorageArea;
  state: PanelState;
  draw: () => void;
  /**
   * Graph wiring of a scan: the core client factory (null when signed out, then no graph is queued) and
   * the job poll timings. Absent in tests that never queue a graph job.
   */
  graph?: {
    client: () => GraphClient | null;
    pollMs?: number;
    maxWaitMs?: number;
  };
}): Required<
  Pick<PanelHandlers, "onScan" | "onScanStop" | "onScanRetryChunk" | "onGraphPartRetry" | "loadStoredGraph">
> {
  const { api, area, state, draw, graph } = deps;

  /** Counter of the scan whose graph job may still write the state: the latest scan wins. */
  let graphRun = 0;
  /** Count of started scans: only the latest one shows its usage line. A stored-graph load does not count. */
  let scanRun = 0;
  /** True once a graph read was queued for the current scan: a chunk retry then queues none. */
  let graphRead = false;
  /** True when the graph read of the current scan failed: a later chunk retry keeps that failure. */
  let graphFailed = false;
  /** The graph read or part retry in flight: Stop aborts it. */
  let activeRead: GraphRead | null = null;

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
   * True when the scan that just ended owes a graph read: it neither failed nor was stopped, and at least
   * one chunk is done. A scan with no done chunk, a stopped scan and a failed one queue no graph job.
   */
  const graphDue = (): boolean =>
    state.status.kind === "idle" &&
    state.scan !== undefined &&
    state.scan.stopped !== true &&
    state.scanFatal === undefined &&
    state.scan.chunks.some((chunk) => chunk.state === "done");

  /**
   * Ends the strip of the scan the panel started, and records its jobs line once the graph read is over.
   * A stopped scan records nothing: Stop already shows Stopped. A failed graph read keeps its own failure.
   */
  const endScan = (): void => {
    if (state.scan === undefined) return;
    state.scan = { ...state.scan, running: false };
    if (state.scan.stopped !== true && !state.lastJob) recordScanEnd(state);
  };

  /**
   * A chunk retry that ends a panel-started scan queues its graph read now, if the scan had none yet: the first
   * done retry starts it, and the jobs line follows the graph outcome. A later retry re-records the scan's outcome
   * unless the graph read failed. A scan the card started queues no graph job, so its retry changes nothing here.
   */
  const settleRetriedScan = async (): Promise<void> => {
    if (
      state.scan === undefined ||
      state.scan.running ||
      state.scan.stopped === true ||
      state.scan.panelOwned !== true ||
      state.status.kind !== "idle" ||
      state.scanFatal !== undefined
    )
      return;
    const started = scanRun;
    if (!graphRead) {
      graphRead = true;
      state.lastJob = null;
      // The scan runs again while its graph is read: the strip draws Stop.
      state.scan = { ...state.scan, running: true };
      await runGraph(++graphRun);
      // A newer scan took over while the graph read ran: it owns the strip and the jobs line.
      if (started !== scanRun) return;
      // The read is over (the type still holds the value from before the await).
      const ended = state.scan as ScanProgress | undefined;
      if (ended !== undefined) state.scan = { ...ended, running: false };
      // Stop during the read keeps Stopped.
      if (ended?.stopped === true) return;
    }
    if (!graphFailed) {
      state.lastJob = null;
      recordScanEnd(state);
    }
  };

  /** Marks the graph read failed: the jobs line shows Failed until a retry of the failed parts clears it. */
  const failGraph = (): void => {
    graphFailed = true;
    state.lastJob = { kind: "scan", outcome: "failed" };
  };

  /** Polling timings of a graph part: the wiring's, or the defaults. */
  const graphTiming = (): { pollMs: number; maxWaitMs: number } => ({
    pollMs: graph?.pollMs ?? POLL_MS,
    maxWaitMs: graph?.maxWaitMs ?? SCAN_JOB_MAX_WAIT_MS,
  });

  /**
   * Queues the scanned page's scan.graph parts, polls them and loads the graph view. A failed part keeps its
   * input for a retry; the read fails when any part failed or none is done. A stopped read loads what is stored.
   */
  const readGraphParts = async (client: GraphClient, run: number, read: GraphRead): Promise<void> => {
    const reply = await api.runtime.sendMessage({ type: "panel:scanPage" });
    if (run !== graphRun) return;
    // A page the read cannot reach fails the graph, unless Stop ended the read.
    if (!reply.ok || !isScanPageInfo(reply.data)) {
      if (!read.stopped()) failGraph();
      return;
    }
    const page = reply.data;
    const results = await runGraphParts(client, graphPartInputs(page), read, graphTiming());
    if (run !== graphRun) return;
    // Parts finish in any order: the failed ones list in part order, and the first fatal one sets the scan's fatal failure.
    const failedResults = results
      .flatMap((result) => (result.kind === "failed" ? [result] : []))
      .sort((a, b) => a.input.partIndex - b.input.partIndex);
    const failed = failedResults.map((result) => result.input);
    state.graphPartFailures = failed.length > 0 ? failed : undefined;
    const fatalResults = failedResults.flatMap((result) => {
      const failure = scanFatalOf(result.failure.code, result.failure.detail);
      return failure === undefined ? [] : [{ partIndex: result.input.partIndex, failure }];
    });
    state.fatalGraphParts = fatalResults.map((result) => result.partIndex);
    if (fatalResults[0] !== undefined) state.scanFatal = fatalResults[0].failure;
    // A read with no part done shows no graph; a stopped read still loads what is stored.
    const anyDone = results.some((result) => result.kind === "done");
    const stored = anyDone || read.stopped() ? await readStoredGraph(client, page.pageKey) : null;
    if (run !== graphRun) return;
    if (stored !== null) {
      state.graph = stored.graphPage;
      state.graphTopics = stored.graphTopics;
    }
    if (read.stopped()) return;
    if (!anyDone || stored === null || failed.length > 0) failGraph();
  };

  /** Queues one failed part again with its own text, index and total, then reloads the graph once it is done. */
  const retryGraphPart = async (client: GraphClient, input: ScanGraphInput, run: number, read: GraphRead): Promise<void> => {
    const [outcome] = await runGraphParts(client, [input], read, graphTiming());
    if (run !== graphRun || read.stopped() || outcome === undefined || outcome.kind === "cancelled") return;
    const otherFatal = (state.fatalGraphParts ?? []).filter((partIndex) => partIndex !== input.partIndex);
    if (outcome.kind === "failed") {
      const fatal = scanFatalOf(outcome.failure.code, outcome.failure.detail);
      state.fatalGraphParts = fatal === undefined ? otherFatal : [...otherFatal, input.partIndex];
      if (fatal !== undefined) state.scanFatal = fatal;
      else clearResolvedFatal(state);
      return;
    }
    state.fatalGraphParts = otherFatal;
    const remaining = (state.graphPartFailures ?? []).filter((part) => part.partIndex !== input.partIndex);
    state.graphPartFailures = remaining.length > 0 ? remaining : undefined;
    clearResolvedFatal(state);
    const stored = await readStoredGraph(client, input.pageKey);
    if (run !== graphRun) return;
    if (stored !== null) {
      state.graph = stored.graphPage;
      state.graphTopics = stored.graphTopics;
    }
    // Another part still failed, or the graph did not load: the scan keeps reading failed.
    if (stored === null || remaining.length > 0) {
      failGraph();
      return;
    }
    graphFailed = false;
    state.lastJob = null;
    recordScanEnd(state);
  };

  /** Runs one graph read (the whole page, or the parts of a chunk retry); Stop aborts it through activeRead. */
  const runGraph = async (run: number): Promise<void> => {
    if (graph === undefined) return;
    const client = graph.client();
    if (client === null) return;
    state.graphLoading = true;
    draw();
    const read = startGraphRead(client, () => run === graphRun);
    activeRead = read;
    try {
      await readGraphParts(client, run, read);
    } catch {
      if (run === graphRun && !read.stopped()) failGraph();
    } finally {
      if (activeRead === read) activeRead = null;
      // Only the latest run clears the loading line; a newer scan or read owns it.
      if (run === graphRun) state.graphLoading = false;
    }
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
    const examOn = (): boolean => state.examMode === true || state.examReadFailed === true;
    if (examOn()) return;
    const client = graph.client();
    if (client === null) return;
    const run = ++graphRun;
    const pageKey = await readPageKey();
    // Exam mode may have turned on during the read: the stored answers stay hidden.
    if (examOn()) return;
    // The loading line shows only once there is a page to read: a panel over no page is not redrawn.
    if (pageKey !== null && run === graphRun) {
      state.graphLoading = true;
      draw();
    }
    const stored = pageKey === null ? null : await readStoredGraph(client, pageKey);
    if (run !== graphRun || examOn()) return;
    // The read is the latest run: it clears the loading line, since a graph job it cut short skips its own clear.
    const wasLoading = state.graphLoading === true;
    state.graphLoading = false;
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
    client: Pick<CoreClient, "graphPage" | "graphTopics">,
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

    async onScan() {
      // A scan already in flight: the second click sends nothing.
      if (state.status.kind === "scanning") return;
      // A new job replaces the last one's Done or Failed: the jobs line shows only the job in flight.
      state.lastJob = null;
      state.status = { kind: "scanning" };
      state.scan = { running: true, chunks: [], panelOwned: true };
      // The graph view of an earlier scan goes too: the new scan loads its own.
      state.graph = undefined;
      state.graphTopics = undefined;
      // The failed parts and left-out lines of an earlier scan's read go too: this scan's reply and graph read set their own.
      clearScanReadState(state);
      // The loading line of an earlier read or job goes too: this scan's graph run sets its own.
      state.graphLoading = false;
      // The usage line of an earlier scan goes too: this scan's line appears once it has ended.
      state.scanUsage = undefined;
      // Both claimed before the first await: an earlier scan ending during it must not show its line.
      const run = ++graphRun;
      const usageRun = ++scanRun;
      graphRead = false;
      graphFailed = false;
      // The usage totals before this scan; their difference after the graph load is this scan's usage.
      // A failed read leaves the line out: the scan still ends.
      const usageStart = area === undefined ? null : await loadScanUsage(area).catch(() => null);
      draw();
      try {
        applyScanReply(await api.runtime.sendMessage({ type: "panel:scanConcepts" }));
      } catch (err) {
        state.status = { kind: "error", reason: "failed", failure: thrownFailureOf(err) };
      }
      await refreshEngineMissing(area, state);
      // The strip shows the scan, still running, while the graph job runs.
      draw();
      if (graphDue()) {
        graphRead = true;
        await runGraph(run);
      }
      // A newer scan owns the strip and the jobs line: this scan's end changes neither.
      if (usageRun === scanRun) endScan();
      if (area !== undefined && usageStart !== null) {
        const usageEnd = await loadScanUsage(area).catch(() => null);
        // A newer scan owns the line: this scan's end shows nothing then. Checked after the read it may start in.
        if (usageEnd !== null && usageRun === scanRun) state.scanUsage = scanUsageSince(usageStart, usageEnd);
      }
      draw();
    },

    onScanStop() {
      // Stop aborts the graph read in flight: no further part, the open jobs cancelled, the stored graph loaded.
      activeRead?.stop();
      // Stop sets the scan to Stopped in one step: running off and stopped on, in one assignment.
      if (state.scan !== undefined) {
        const cancelledScanIds = state.scan.scanId === undefined ? [] : [state.scan.scanId];
        state.scan = { ...state.scan, running: false, stopped: true, cancelledScanIds };
      }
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

    async onGraphPartRetry(partIndex: number) {
      const client = graph?.client() ?? null;
      const input = (state.graphPartFailures ?? []).find((part) => part.partIndex === partIndex);
      // One read at a time: a second one would take over the run and the Stop of the first.
      if (client === null || input === undefined || activeRead?.live() === true) return;
      const run = ++graphRun;
      const read = startGraphRead(client, () => run === graphRun);
      activeRead = read;
      state.graphLoading = true;
      // The scan runs again while its part is queued: the strip draws Stop.
      if (state.scan !== undefined) state.scan = { ...state.scan, running: true, stopped: false };
      draw();
      try {
        await retryGraphPart(client, input, run, read);
      } catch {
        if (run === graphRun && !read.stopped()) failGraph();
      } finally {
        if (activeRead === read) activeRead = null;
        if (run === graphRun) {
          state.graphLoading = false;
          if (state.scan !== undefined) state.scan = { ...state.scan, running: false };
        }
      }
      draw();
    },

    async onScanRetryChunk(chunkId: number) {
      try {
        const reply = await api.runtime.sendMessage({ type: "panel:scanRetryChunk", chunkId });
        // A done retry marks the chunk done in the strip, so no Retry stays on it; a failed one keeps
        // the failed chunk (the progress listener marks the chunk again).
        if (reply.ok && isChunkEvent(reply.data) && reply.data.state === "done") {
          if (state.scan !== undefined) {
            const chunkId = reply.data.chunkId;
            const chunks = state.scan.chunks.map((chunk) =>
              chunk.chunkId === chunkId ? { ...chunk, state: "done" as const } : chunk,
            );
            state.scan = { ...state.scan, chunks };
          }
          // The retry event carries no left-out counts, so the earlier scan's line is hidden, not kept stale.
          state.scanLeftOut = undefined;
          // With the fatal failure cleared, the skipped graph read runs.
          clearResolvedFatal(state);
          await settleRetriedScan();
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
