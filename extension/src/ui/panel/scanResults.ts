import type { PanelHandlers } from "../../types";
import { el } from "../dom";
import { INLINE_PENDING_COPY, TEXT_SCAN_RESULTS } from "../strings";

const [
  TITLE,
  SCAN_PAGE,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  KNOWN,
  LEARNING,
  NEW,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  ,
  EMPTY,
  SCANNING,
  ERROR,
  OFFLINE,
  ,
  FAILED,
] = TEXT_SCAN_RESULTS;

/** Concept state shown as a badge on a scan-result row. */
export type ScanResultState = "new" | "learning" | "known";

/**
 * One concept row: its label and state. Long labels clamp to two lines. A row with a topicId and a
 * state other than known shows the "I know this" button.
 */
export interface ScanResultRow {
  label: string;
  state: ScanResultState;
  topicId?: number;
}

/** Screen state: empty (no scan yet), loading, error, offline, or ready with rows. */
export type ScanResultsStatus = "empty" | "loading" | "error" | "offline" | "ready";

/**
 * Props of the scan-results screen. `message` is the banner copy for the error and offline states
 * (mapped from the failure by the caller); unset shows the scan's own failure copy. `failedCount`
 * is the number of blocks that failed to scan; unset or 0 shows no failure line.
 */
export interface ScanResultsProps {
  status: ScanResultsStatus;
  rows: ScanResultRow[];
  message?: string;
  failedCount?: number;
}

const BADGE: Record<ScanResultState, string> = { new: NEW, learning: LEARNING, known: KNOWN };

/** One ready row: label, state badge and, for a tagged row not yet known, the "I know this" button. */
function renderScanRow(row: ScanResultRow, handlers: PanelHandlers): HTMLElement {
  const item = el("li", undefined, "rrow");
  const badge = el("span", BADGE[row.state], `badge sg ${row.state}`);
  item.append(el("span", row.label, "nm clamp2"), badge);
  const topicId = row.topicId;
  if (topicId === undefined || row.state === "known") return item;
  const button = el("button", INLINE_PENDING_COPY.knownIKnowThis, "btn");
  button.type = "button";
  const note = el("span", undefined, "note");
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const outcome = await handlers.onKnown(topicId);
      // Success re-renders the row in place: badge known, no button.
      badge.textContent = KNOWN;
      badge.className = "badge sg known";
      button.remove();
      note.textContent = outcome === "saved" ? INLINE_PENDING_COPY.knownSaved : INLINE_PENDING_COPY.knownQueuedOffline;
    } catch {
      note.textContent = INLINE_PENDING_COPY.knownFailed;
      button.disabled = false;
    }
  });
  item.append(button, note);
  return item;
}

/**
 * Scan results: the title and Scan page button, then one body per state. Ready rows show the
 * concept label (clamped to two lines), its state badge and the "I know this" button. Scan page
 * always shows and calls onScan.
 */
export function renderScanResults(props: ScanResultsProps, handlers: PanelHandlers): HTMLElement {
  const screen = el("section", undefined, "scan-results");
  screen.append(el("h2", TITLE));
  const scan = el("button", SCAN_PAGE, "btn scan-page");
  scan.type = "button";
  scan.addEventListener("click", () => void handlers.onScan());
  screen.append(scan);
  if (props.status === "empty") {
    screen.append(el("p", EMPTY, "empty"));
  } else if (props.status === "loading") {
    screen.append(el("p", SCANNING, "loading"));
  } else if (props.status === "error") {
    screen.append(el("p", props.message ?? ERROR, "banner err"));
  } else if (props.status === "offline") {
    screen.append(el("p", props.message ?? OFFLINE, "banner warn"));
  } else {
    const list = el("ul", undefined, "rows");
    for (const row of props.rows) list.append(renderScanRow(row, handlers));
    screen.append(list);
  }
  const failedCount = props.failedCount ?? 0;
  if (failedCount > 0) screen.append(el("p", `${FAILED} ${failedCount}`, "failed"));
  return screen;
}
