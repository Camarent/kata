import type { PanelHandlers } from "./types";
import { el } from "./ui/dom";
import { SCAN_RESULTS_TEXT } from "./ui/strings";
import { userMessage } from "./ui/userMessage";
import { routeScreen } from "./ui/panel/router";
import type { ScanResultRow, ScanResultsStatus } from "./ui/panel/scanResults";
import { renderScanStrip } from "./ui/panel/scanStrip";
import { ERROR_TEXT, SCANNING_TEXT, partialText, type ErrorReason } from "./ui/panel/statusText";
import type { PanelRow, PanelState, PanelStatus } from "./sidepanelState";

/** Status line text; errors name the cause in plain words. */
export function statusText(status: PanelStatus): string {
  switch (status.kind) {
    case "idle":
      return "";
    case "scanning":
      return SCANNING_TEXT;
    case "partial":
      return partialText(status.done, status.total);
    case "error":
      return ERROR_TEXT[status.reason];
    case "notice":
      return status.text;
  }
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
  };
}

/** Error class userMessage maps each scan failure reason from. */
const REASON_ERROR_NAME: Record<ErrorReason, string> = { timeout: "TimeoutError", auth: "AuthError", failed: "Error" };

/**
 * Banner status and mapped copy for a failed scan: a timeout is offline; auth and other failures are
 * errors. The copy comes from userMessage, fed an Error of the reason's class.
 */
function scanFailure(reason: ErrorReason): { status: ScanResultsStatus; message: string } {
  const err = new Error(reason);
  err.name = REASON_ERROR_NAME[reason];
  return { status: reason === "timeout" ? "offline" : "error", message: userMessage(err) };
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
  const failure = state.status.kind === "error" ? scanFailure(state.status.reason) : null;
  // Every block failed: no concept to list, so the screen shows the error banner.
  let status: ScanResultsStatus = empty ? "empty" : "ready";
  if (rows.length === 0 && failedCount > 0) status = "error";
  if (failure !== null) status = failure.status;
  // A running scan shows the loading bar until the first chunk finishes; finished chunks list their rows at once.
  if (scanning && rows.length === 0) status = "loading";
  const screenProps = {
    status,
    rows: rows.map((row) => scanResultRow(row, state.knownBlocks)),
    failedCount,
    ...(failure === null ? {} : { message: failure.message }),
  };
  const screen = routeScreen("scan-results", screenProps, handlers);
  // A scan in flight or a server down disables the button; the boot script also ignores a second call.
  const serverDown = state.link?.serverUp === false;
  const scanButton = screen.querySelector<HTMLButtonElement>("button.scan-page");
  if (scanButton !== null) scanButton.disabled = scanning || serverDown;
  tab.append(screen);
  if (serverDown) tab.append(el("p", SCAN_RESULTS_TEXT.serverDown, "server-down"));
  // The scan strip and its failed-chunk rows sit above the results while a scan has run.
  if (state.scan !== undefined) {
    tab.prepend(
      renderScanStrip({
        running: state.scan.running,
        stopped: state.scan.stopped === true,
        chunks: state.scan.chunks,
        onStop: () => void handlers.onScanStop?.(),
        onRetryChunk: (chunkId) => void handlers.onScanRetryChunk?.(chunkId),
      }),
    );
  }
  if (failure === null) tab.append(el("p", statusText(state.status), "status"));
  return tab;
}
