import { extractedChunks, type ChunkBlock, type ConceptScanError, type ConceptScanResult, type ScanChunkEvent } from "./conceptScan";
import type { CoreClient } from "./coreClient";
import { scanEnded, startsScan, type PanelReply, type ScanPageInfo, type ScanProgressMessage } from "./messages";
import type { PanelHandlers } from "./types";
import { loadEngineMissing } from "./engineStatus";
import type { JobEnd, PanelRow, PanelState, ScanFailure } from "./sidepanelState";
import type { PanelChromeLike } from "./sidepanelBoot";
import { POLL_MS, SCAN_JOB_MAX_WAIT_MS } from "./config";
import type { StorageArea } from "./tokenStore";
import { hasFailureCopy, providerOutcomes } from "./ui/failureMessages";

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

/** The known flag of one extracted block: true only when every concept in it is already known. */
function knownOf(block: ConceptScanResult["blocks"][number]): boolean | null {
  return block.concepts.length > 0 && block.concepts.every((concept) => concept.state === "known") ? true : null;
}

/**
 * Panel rows of a finished concept scan: one per extracted block under the page's topic. A failed
 * chunk carries no blocks, so it never becomes a row here.
 */
export function rowsFromScanResult(result: ConceptScanResult): PanelRow[] {
  const topic = { id: result.topicId, category: result.area, label: result.topic };
  return result.blocks.map((block) => rowOf(block, topic));
}

/** The concept of a block's state icons: its first matched concept, when one matched. */
function conceptIdOf(block: ChunkBlock): number | undefined {
  return block.concepts.find((concept) => concept.conceptId !== null)?.conceptId ?? undefined;
}

/** The earlier merges of the block's concept (its first matched concept); undefined when none matched. */
function alsoKnownAsOf(block: ChunkBlock): PanelRow["alsoKnownAs"] {
  return block.concepts.find((concept) => concept.conceptId !== null)?.alsoKnownAs;
}

/** One panel row for a scanned block under `topic`, carrying the block's heading and concept when it has them. */
function rowOf(block: ChunkBlock, topic: PanelRow["topic"]): PanelRow {
  const heading = block.heading === undefined ? {} : { heading: block.heading };
  const conceptId = conceptIdOf(block);
  const concept = conceptId === undefined ? {} : { conceptId };
  const aliases = alsoKnownAsOf(block);
  const alsoKnownAs = aliases === undefined ? {} : { alsoKnownAs: aliases };
  return { blockId: block.blockId, topic, known: knownOf(block), ...heading, ...concept, ...alsoKnownAs };
}

/** Panel rows of one done chunk event (a retry's outcome), under the chunk's target topic. */
function rowsFromChunkEvent(event: Pick<ScanChunkEvent, "target" | "blocks">): PanelRow[] {
  if (event.target === undefined || event.blocks === undefined) return [];
  const topic = { id: event.target.topicId, category: event.target.area, label: event.target.topic };
  return event.blocks.map((block) => rowOf(block, topic));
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
    if (startsScan(message, known, message.total)) {
      state.scan = { running: true, chunks: [] };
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
  state.scan = { running: scan.running, chunks };
  // A chunk event that leaves every chunk in a final state ends the scan: the strip then reads done.
  if (scanEnded(chunks.map((chunk) => chunk.state), message.total)) {
    state.scan = { ...state.scan, running: false };
    state.lastJob = { kind: "scan", outcome: scanOutcome(state) };
  }
  // A done chunk's rows show at once, replacing any earlier rows of the same blocks.
  if (message.state === "done") {
    const done = rowsFromChunkEvent(message);
    const blockIds = new Set(done.map((row) => row.blockId));
    state.rows = [...state.rows.filter((row) => !blockIds.has(row.blockId)), ...done];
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

/** The scan handlers of the Scan tab: chunk scan, its strip actions, all over the panel state. */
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

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls one scan.graph job until it is done, as the scan code polls scan.extract. Throws when it failed or ran past `maxWaitMs`. */
async function waitForGraphJob(
  client: Pick<CoreClient, "jobStatus">,
  jobId: number,
  pollMs: number,
  maxWaitMs: number,
): Promise<void> {
  const started = Date.now();
  for (;;) {
    const status = await client.jobStatus(jobId);
    if (status.status === "done") return;
    if (status.status === "failed") throw new Error("graph job failed");
    if (Date.now() - started >= maxWaitMs) throw new Error("graph job timed out");
    await sleep(pollMs);
  }
}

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
    client: () => Pick<CoreClient, "scanGraph" | "jobStatus" | "graphPage"> | null;
    pollMs?: number;
    maxWaitMs?: number;
  };
}): Pick<PanelHandlers, "onScan" | "onScanStop" | "onScanRetryChunk"> {
  const { api, area, state, draw, graph } = deps;

  /** Counter of the scan whose graph job may still write the state: the latest scan wins. */
  let graphRun = 0;

  /** Stores a scan reply: rows and idle on a result, the error status on a failure. */
  const applyScanReply = (reply: PanelReply): void => {
    if (reply.ok) {
      const data: unknown = reply.data;
      if (isScanError(data)) {
        state.status = { kind: "error", reason: resultErrorReason(data), ...failureOf(data) };
      } else if (isScanResult(data)) {
        state.rows = rowsFromScanResult(data);
        applyResultChunks(state, data);
        state.status = { kind: "idle" };
      } else {
        state.status = { kind: "error", reason: "failed" };
      }
    } else {
      state.status = { kind: "error", reason: scanErrorReason(reply) };
    }
  };

  /**
   * Queues the scanned page's scan.graph job, polls it and loads its graph view into the state. A failure
   * (a refused queue, a failed or timed-out job, a refused graphPage) sets the failed line on the jobs line;
   * the scan's rows and status stay, so the old list still renders. `run` is the scan's counter value: when a
   * newer scan started meanwhile, this graph run touches neither state.graph nor state.lastJob.
   */
  const runGraph = async (run: number): Promise<void> => {
    if (graph === undefined) return;
    const client = graph.client();
    if (client === null) return;
    try {
      const reply = await api.runtime.sendMessage({ type: "panel:scanPage" });
      if (run !== graphRun) return;
      if (!reply.ok || !isScanPageInfo(reply.data)) return;
      const page = reply.data;
      const jobId = await client.scanGraph({ pageKey: page.pageKey, url: page.url, title: page.title, text: page.text });
      if (run !== graphRun) return;
      await waitForGraphJob(client, jobId, graph.pollMs ?? POLL_MS, graph.maxWaitMs ?? SCAN_JOB_MAX_WAIT_MS);
      if (run !== graphRun) return;
      const graphPage = await client.graphPage(page.pageKey);
      if (run !== graphRun) return;
      state.graph = graphPage;
    } catch {
      if (run !== graphRun) return;
      state.lastJob = { kind: "scan", outcome: "failed" };
    }
  };

  return {
    async onScan() {
      // A scan already in flight: the second click sends nothing.
      if (state.status.kind === "scanning") return;
      // A new job replaces the last one's Done or Failed: the jobs line shows only the job in flight.
      state.lastJob = null;
      state.status = { kind: "scanning" };
      state.scan = { running: true, chunks: [] };
      // Rows of an earlier scan go: the loading bar shows until the first chunk rows arrive.
      state.rows = [];
      // The graph view of an earlier scan goes too: the new scan loads its own.
      state.graph = undefined;
      const run = ++graphRun;
      draw();
      try {
        applyScanReply(await api.runtime.sendMessage({ type: "panel:scanConcepts" }));
      } catch (err) {
        state.status = { kind: "error", reason: "failed", failure: thrownFailureOf(err) };
      }
      if (state.scan !== undefined) state.scan.running = false;
      recordScanEnd(state);
      await refreshEngineMissing(area, state);
      // The old rows show while the graph job runs.
      draw();
      await runGraph(run);
      draw();
    },

    onScanStop() {
      if (state.scan !== undefined) state.scan.stopped = true;
      draw();
      void api.runtime.sendMessage({ type: "panel:scanCancel" });
    },

    async onScanRetryChunk(chunkId: number) {
      try {
        const reply = await api.runtime.sendMessage({ type: "panel:scanRetryChunk", chunkId });
        // A done retry replaces its chunk's rows and marks the chunk done in the strip, so no Retry
        // stays on it; a failed one keeps the failed-chunk row (the progress listener marks the chunk again).
        if (reply.ok && isChunkEvent(reply.data) && reply.data.state === "done") {
          const retried = rowsFromChunkEvent(reply.data);
          const blockIds = new Set(retried.map((row) => row.blockId));
          state.rows = [...state.rows.filter((row) => !blockIds.has(row.blockId)), ...retried];
          if (state.scan !== undefined) {
            const chunkId = reply.data.chunkId;
            const chunks = state.scan.chunks.map((chunk) =>
              chunk.chunkId === chunkId ? { ...chunk, state: "done" as const } : chunk,
            );
            state.scan = { running: state.scan.running, chunks };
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
