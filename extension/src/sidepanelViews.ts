import type { PanelHandlers } from "./types";
import { el } from "./ui/dom";
import type { FailureAction } from "./ui/failureMessages";
import { SCAN_STATUS_COPY } from "./ui/strings";
import { userMessage } from "./ui/userMessage";
import { routeScreen } from "./ui/panel/router";
import type { ScanResultRow, ScanResultsStatus } from "./ui/panel/scanResults";
import type { SummaryTopicView } from "./ui/panel/summaryPanel";
import { errorBanner, renderScanStrip } from "./ui/panel/scanStrip";
import { scanFailureCopy, statusText, type ErrorReason } from "./ui/panel/statusText";
import type { PanelRow, PanelState, PanelStatus, ScanFailure } from "./sidepanelState";
import { SCAN_EXTRACT_WINDOW } from "./conceptScan";
import type { GraphPageOut } from "./coreClient";
import type { GraphViewData } from "./ui/panel/graphView";
import type { FailureDetailsContext } from "./ui/panel/failureDetails";

/**
 * Runs the single-chunk retry for each id with at most SCAN_EXTRACT_WINDOW calls in flight. A rejected
 * retry is skipped so the rest still run; the chunk's own row shows whether its retry failed.
 */
async function retryChunksInWindow(chunkIds: readonly number[], retry: (chunkId: number) => void | Promise<void>): Promise<void> {
  const queue = chunkIds.values();
  const worker = async (): Promise<void> => {
    for (const chunkId of queue) {
      try {
        await retry(chunkId);
      } catch {
        // Skipped on purpose: the next chunk still gets its retry.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SCAN_EXTRACT_WINDOW, chunkIds.length) }, worker));
}

/** True for a block whose scan failed: no topic, with the reason the scan gave. Failed blocks are counted, not listed. */
function isFailedRow(row: PanelRow): boolean {
  return row.topic === null && row.reason !== undefined;
}

/** Scan-results row for one panel row: its topic label and known/new state. A block the user marked
 * "I know this" stays known even when a re-scan reports it new again. */
function scanResultRow(row: PanelRow, knownBlocks?: Set<string>): ScanResultRow {
  const topicId = row.topic?.id;
  const label = row.topic?.label ?? "no topic";
  return {
    label,
    subject: row.heading ?? label,
    state: row.known === true || knownBlocks?.has(row.blockId) === true ? "known" : "new",
    blockId: row.blockId,
    ...(topicId === undefined ? {} : { topicId }),
    ...(row.conceptId === undefined ? {} : { conceptId: row.conceptId }),
    ...(row.alsoKnownAs === undefined ? {} : { alsoKnownAs: row.alsoKnownAs }),
  };
}

/** Knowledge summary topics of the tagged rows: each topic with the number of its rows. Untagged rows add none. */
function summaryTopics(rows: PanelRow[]): SummaryTopicView[] {
  const byId = new Map<number, SummaryTopicView>();
  for (const row of rows) {
    if (row.topic === null) continue;
    const entry = byId.get(row.topic.id);
    if (entry === undefined) byId.set(row.topic.id, { name: row.topic.label, conceptCount: 1 });
    else entry.conceptCount += 1;
  }
  return [...byId.values()];
}

/** Error class userMessage maps each scan failure reason from. */
const REASON_ERROR_NAME: Record<ErrorReason, string> = { timeout: "TimeoutError", auth: "AuthError", failed: "Error" };

/** Context lines of a failed scan's Details block: the failed job's id and failure time, each when stored. */
function failureContextOf(failure: ScanFailure): FailureDetailsContext {
  return {
    ...(failure.jobId === undefined ? {} : { jobId: String(failure.jobId) }),
    ...(failure.time === undefined ? {} : { time: failure.time }),
    ...(failure.error === undefined ? {} : { error: failure.error }),
  };
}

/**
 * Banner status, mapped copy and, for a failed job, its copyable details of a failed scan: a timeout is
 * offline; auth and other failures are errors. A failed scan's copy comes from its job's code; the other
 * reasons come from userMessage, fed an Error of the reason's class.
 */
function scanFailure(
  error: Extract<PanelStatus, { kind: "error" }>,
): { status: ScanResultsStatus; message: string; details?: string; action?: FailureAction } {
  if (error.reason === "failed") {
    const copy = scanFailureCopy(error.failure);
    return { status: "error", message: copy.message, details: copy.details, ...(copy.action === undefined ? {} : { action: copy.action }) };
  }
  const err = new Error(error.reason);
  err.name = REASON_ERROR_NAME[error.reason];
  return { status: error.reason === "timeout" ? "offline" : "error", message: userMessage(err) };
}

/** The graph view data of a loaded page graph: its concept refs as concepts with their page contexts, plus its mentions. */
function graphViewDataOf(page: GraphPageOut): GraphViewData {
  return {
    topics: [],
    concepts: page.concepts.map((ref) => ({
      ...ref,
      edges: [],
      points: [],
      contexts: page.contexts.filter((context) => context.concept_id === ref.id).map(({ id, text }) => ({ id, text })),
    })),
    mentions: page.mentions,
  };
}

/**
 * Scan tab: the scan-results screen with its one row list ("I know this" on each tagged row). A failed
 * scan shows its banner on the screen instead of the raw status line.
 */
export function renderScanTab(state: PanelState, handlers: PanelHandlers): HTMLElement {
  const tab = el("div", undefined, "scan-tab");
  const scanning = state.status.kind === "scanning";
  const rows = state.rows.filter((row) => !isFailedRow(row));
  const failedCount = state.rows.length - rows.length;
  const empty = state.rows.length === 0 && state.status.kind === "idle";
  const failure = state.status.kind === "error" ? scanFailure(state.status) : null;
  const failedScan = state.status.kind === "error" && state.status.reason === "failed";
  // The strip shows a failed scan's error text only when the scan state exists; otherwise the banner keeps it.
  const stripShowsError = failedScan && state.scan !== undefined;
  // Every block failed: no concept to list, so the screen shows the error banner.
  let status: ScanResultsStatus = empty ? "empty" : "ready";
  if (rows.length === 0 && failedCount > 0) status = "error";
  if (failure !== null) status = failure.status;
  // A running scan shows the loading bar until the first chunk finishes; finished chunks list their rows at once.
  if (scanning && rows.length === 0) status = "loading";
  const topics = summaryTopics(rows);
  // A server down disables the Scan page button with its hint. A scan in flight does not: the jobs line shows it, and the boot script ignores a second call.
  const serverDown = state.link?.serverUp === false;
  const screenProps = {
    status,
    rows: rows.map((row) => scanResultRow(row, state.knownBlocks)),
    failedCount,
    // The Knowledge summary segment shows only when some row is tagged with a topic.
    ...(topics.length === 0 ? {} : { topics }),
    ...(failure === null || stripShowsError ? {} : { message: failure.message }),
    ...(serverDown ? { scanDisabledHint: SCAN_STATUS_COPY.scanPageDisabledHint } : {}),
    ...(state.graph == null ? {} : { graph: graphViewDataOf(state.graph) }),
  };
  const screen = routeScreen("scan-results", screenProps, handlers);
  // A failed scan shows its error text in the strip; the screen body keeps only the heading and Retry.
  if (stripShowsError) screen.querySelector(".banner.err")?.remove();
  tab.append(screen);
  // The one status slot: the scan strip while a scan has chunks, and the server-unreachable banner. It is the first child, above the Scan page button.
  const slot = el("div", undefined, "scan-status-slot");
  if (state.scan !== undefined) {
    slot.append(renderScanStrip({
      running: state.scan.running,
      stopped: state.scan.stopped === true,
      failed: failure !== null,
      chunks: state.scan.chunks,
      onStop: () => void handlers.onScanStop?.(),
      onRetryChunk: (chunkId) => void handlers.onScanRetryChunk?.(chunkId),
      onRetryScan: () => void handlers.onScan(),
      // Each failed chunk gets the single-chunk retry; no new scan and no classify call.
      onRetryFailed: () => {
        const failedIds = (state.scan?.chunks ?? []).filter((chunk) => chunk.state === "failed").map((chunk) => chunk.chunkId);
        void retryChunksInWindow(failedIds, (chunkId) => handlers.onScanRetryChunk?.(chunkId));
      },
      ...(failure?.details === undefined ? {} : { failureDetails: failure.details }),
      ...(state.status.kind === "error" && state.status.failure !== undefined ? { failureContext: failureContextOf(state.status.failure) } : {}),
      ...(stripShowsError && failure !== null ? { errorText: failure.message } : {}),
      ...(stripShowsError && failure?.action !== undefined ? { errorAction: failure.action } : {}),
      // The failure's next step is in Settings: the models page holds the local model and the cloud key.
      onOpenSettings: () => void handlers.onOpenSettingsPage?.("models"),
      ...(state.engineMissing === undefined ? {} : { engineMissing: state.engineMissing }),
    }));
  }
  if (serverDown) slot.append(errorBanner(SCAN_STATUS_COPY.serverUnreachable));
  if (slot.childElementCount > 0) tab.prepend(slot);
  // The status line is the strip's job while a strip exists; without one, the line keeps the state word.
  if (failure === null && state.scan === undefined) tab.append(el("p", statusText(state.status), "status"));
  return tab;
}
