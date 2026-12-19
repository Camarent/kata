import type { ScanChunkState } from "../../conceptScan";
import type { ModelhostFailureDetail } from "../../coreClient";
import type { EngineMissing } from "../../engineStatus";
import { button, el } from "../dom";
import { type FailureAction, failureMessage, providerOutcomes } from "../failureMessages";
import { PIN_TEXT, SCAN_STATUS_COPY, STRIP_PENDING_COPY } from "../strings";
import { type FailureDetailsContext, renderFailureDetails } from "./failureDetails";

// The inventory (ui/strings.ts) pins every TEXT_ array, so the strip reads its words from PIN_TEXT.

/** Text between the parts of the strip line (state, progress, model). */
const STRIP_SEPARATOR = " · ";

/** Failure code shown for a failed chunk whose job stored no code: the unknown copy. */
const UNKNOWN_FAILURE_CODE = "unknown";

/** Latest progress of one scan chunk, as the strip shows it. */
export interface ScanStripChunk {
  chunkId: number;
  state: ScanChunkState;
  /** 1-based place among the chunks the scan extracts; absent on a skipped chunk. */
  position?: number;
  total: number;
  provider?: string;
  model?: string;
  failedCode?: string;
  failedDetail?: ModelhostFailureDetail[];
}

/**
 * Props of the scan strip: the running flag, the chunk states in arrival order and the actions.
 * `failed` is true when the whole scan ended with an error; a failed chunk also reads as failed.
 * `onRetryScan` re-runs the whole scan from the strip, shown only on a failure that is not partial (no partial failure).
 */
interface ScanStripProps {
  running: boolean;
  /** True once Stop was pressed: the strip then reads the stopped state after the scan ends. */
  stopped?: boolean;
  failed?: boolean;
  chunks: ScanStripChunk[];
  onStop: () => void;
  onRetryChunk: (chunkId: number) => void;
  onRetryScan?: () => void;
  /** Re-runs every failed chunk; shown only on a partial failure (some chunks failed, some succeeded). */
  onRetryFailed?: () => void;
  /** Opens the Settings page the failure's next step names; shown on the error when errorAction is settings. */
  onOpenSettings?: () => void;
  /** Copyable details of the failed scan's job (code, provider outcomes); shown only on a failed scan. */
  failureDetails?: string;
  /** Context lines of the whole-failure details: job id and time, each when known. A chunk line appears only on a per-chunk row. */
  failureContext?: FailureDetailsContext;
  /** The failed scan's error text; shown under the status line, before the Details disclosure. */
  errorText?: string;
  /** The next step the failure names; "settings" adds the Open Settings button to the error. */
  errorAction?: FailureAction;
  /** The engine note the last failed job stored; a no_engine chunk row reads its images copy when it is "images". */
  engineMissing?: EngineMissing | null;
}

/** An error banner: the Error label, a separator and the message. The strip and the server-unreachable banner share it. */
export function errorBanner(message: string): HTMLElement {
  const banner = el("p", undefined, "banner err");
  banner.append(
    el("span", SCAN_STATUS_COPY.errorLabel, "scan-error-label"),
    document.createTextNode(STRIP_SEPARATOR),
    el("span", message, "scan-error-message"),
  );
  return banner;
}

/**
 * An empty-result strip: one strip with a single row whose state is the empty message. The card's
 * empty scan shows it; the strip classes and rules are the scan strip's, so both surfaces share them.
 */
export function emptyScanStrip(message: string): HTMLElement {
  const wrap = el("div", undefined, "scan-strip-wrap");
  const strip = el("div", undefined, "scan-strip");
  const row = el("div", undefined, "scan-strip-row");
  row.append(el("span", message, "scan-strip-state"));
  strip.append(row);
  wrap.append(strip);
  return wrap;
}

/** The status copy with its {done} and {total} parts filled in. */
function progressText(done: number, total: number): string {
  return SCAN_STATUS_COPY.progressDone.replace("{done}", String(done)).replace("{total}", String(total));
}

/** The chunk that answered with a provider or model: the latest such chunk. */
function answeredChunk(chunks: ScanStripChunk[]): ScanStripChunk | undefined {
  return [...chunks].reverse().find((chunk) => chunk.provider !== undefined || chunk.model !== undefined);
}

/**
 * The scan strip and its failed-chunk rows, mounted above the scan results. The strip is one element
 * with the stable class `scan-strip`: a row (class `scan-strip-row`) with one state word, the progress
 * "{done} of {total} done" when a chunk is known, the provider and model that answered, and the buttons.
 * A running scan with a known chunk also shows a determinate progress bar. A whole failure shows the
 * error with its Open Settings action and one Retry; a partial failure shows Retry failed chunks and one
 * row per failed chunk (number, mapped message, Retry, Details).
 */
export function renderScanStrip(props: ScanStripProps): HTMLElement {
  const wrap = el("div", undefined, "scan-strip-wrap");
  const strip = el("div", undefined, "scan-strip");
  const row = el("div", undefined, "scan-strip-row");
  const failedChunks = props.chunks.filter((chunk) => chunk.state === "failed");
  const succeeded = props.chunks.filter((chunk) => chunk.state === "done").length;
  // The event total counts chunks the scan has not yet reported, so the larger of the two counts wins.
  const knownChunks = props.chunks.filter((chunk) => chunk.state !== "skipped").length;
  const total = Math.max(knownChunks, ...props.chunks.map((chunk) => chunk.total));
  const failed = !props.running && (props.failed === true || failedChunks.length > 0);
  const partial = failedChunks.length > 0 && succeeded > 0;
  const stateText = props.running
    ? SCAN_STATUS_COPY.state.scanning
    : props.stopped === true
      ? SCAN_STATUS_COPY.state.stopped
      : failed
        ? SCAN_STATUS_COPY.state.failed
        : SCAN_STATUS_COPY.state.done;
  const parts: HTMLElement[] = [el("span", stateText, "scan-strip-state")];
  if (total > 0) parts.push(el("span", progressText(succeeded, total), "scan-strip-chunk"));
  const answered = answeredChunk(props.chunks);
  if (answered !== undefined) {
    const provider = answered.provider ?? "";
    const model = answered.model ?? "";
    parts.push(el("span", `${PIN_TEXT.provider}: ${provider} ${PIN_TEXT.model}: ${model}`, "scan-strip-model"));
  }
  // Parts are separated by a text node, so the strip reads "Scan done · 1 of 1 done" as text.
  parts.forEach((part, position) => {
    if (position > 0) row.append(document.createTextNode(STRIP_SEPARATOR));
    row.append(part);
  });
  if (props.running) row.append(button(SCAN_STATUS_COPY.stopScan, props.onStop, "scan-stop"));
  if (failed && !partial && props.onRetryScan !== undefined) {
    row.append(button(SCAN_STATUS_COPY.retry, props.onRetryScan, "scan-retry-scan"));
  }
  if (partial && props.onRetryFailed !== undefined) {
    row.append(button(STRIP_PENDING_COPY.retryFailed, props.onRetryFailed, "scan-retry-failed"));
  }
  strip.append(row);
  if (props.running && total > 0) {
    const bar = document.createElement("wa-progress-bar");
    bar.setAttribute("value", String((succeeded / total) * 100));
    bar.className = "scan-progress";
    strip.append(bar);
  }
  wrap.append(strip);
  if (failed && props.errorText !== undefined) {
    const error = errorBanner(props.errorText);
    if (props.errorAction === "settings" && props.onOpenSettings !== undefined) {
      error.append(button(SCAN_STATUS_COPY.openSettings, props.onOpenSettings, "scan-open-settings"));
    }
    wrap.append(error);
  }
  if (partial) {
    wrap.append(el("p", `${failedChunks.length} ${STRIP_PENDING_COPY.failedCount}`, "scan-failed-count"));
    const list = el("ul", undefined, "scan-failed");
    for (const chunk of failedChunks) {
      const item = el("li", undefined, "scan-failed-chunk");
      const message = failureMessage(
        chunk.failedCode ?? UNKNOWN_FAILURE_CODE,
        providerOutcomes(chunk.failedDetail ?? []),
        props.engineMissing ?? null,
      );
      const chunkContext: FailureDetailsContext = chunk.position === undefined ? {} : { chunk: `${chunk.position} ${PIN_TEXT.of} ${chunk.total}` };
      if (chunk.position !== undefined) {
        item.append(el("span", `${PIN_TEXT.chunk} ${chunk.position} ${PIN_TEXT.of} ${chunk.total}`, "scan-failed-number"));
      }
      item.append(el("span", message.message, "scan-failed-reason"));
      item.append(button(PIN_TEXT.retry, () => props.onRetryChunk(chunk.chunkId), "scan-retry"));
      item.append(renderFailureDetails(message.details, chunkContext));
      list.append(item);
    }
    wrap.append(list);
  }
  if (failed && props.failureDetails !== undefined) {
    wrap.append(renderFailureDetails(props.failureDetails, props.failureContext ?? {}));
  }
  return wrap;
}
