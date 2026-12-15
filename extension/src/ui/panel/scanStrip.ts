import type { ScanChunkState } from "../../conceptScan";
import type { ModelhostFailureDetail } from "../../coreClient";
import type { EngineMissing } from "../../engineStatus";
import { button, el } from "../dom";
import { failureMessage, providerOutcomes } from "../failureMessages";
import { FAILURE_PENDING_COPY, PIN_TEXT, STRIP_PENDING_COPY } from "../strings";

// The inventory (ui/strings.ts) pins every TEXT_ array, so the strip reads its words from PIN_TEXT.

/** Text between the parts of the strip line (state, chunk, model). */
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
 * `onRetryScan` re-runs the whole scan from the strip, shown only on a failed scan.
 */
interface ScanStripProps {
  running: boolean;
  /** True once Stop was pressed: the strip then reads "Scan stopped" after the scan ends. */
  stopped?: boolean;
  failed?: boolean;
  chunks: ScanStripChunk[];
  onStop: () => void;
  onRetryChunk: (chunkId: number) => void;
  onRetryScan?: () => void;
  /** Re-runs every failed chunk; shown as "Retry failed chunks" only when at least one chunk failed. */
  onRetryFailed?: () => void;
  /** Copyable details of the failed scan's job (code, provider outcomes); shown only on a failed scan. */
  failureDetails?: string;
  /** The failed scan's error text; shown under the status line, before the Details disclosure. */
  errorText?: string;
  /** The engine note the last failed job stored; a no_engine chunk row reads its images copy when it is "images". */
  engineMissing?: EngineMissing | null;
}

/** A Details disclosure with the copyable text: the code and the provider outcomes of a failure. */
function detailsDisclosure(text: string): HTMLElement {
  const details = el("details", undefined, "scan-failed-details");
  details.append(el("summary", STRIP_PENDING_COPY.details));
  details.append(el("pre", text));
  return details;
}

/** The chunk that answered with a provider or model: the latest such chunk. */
function answeredChunk(chunks: ScanStripChunk[]): ScanStripChunk | undefined {
  return [...chunks].reverse().find((chunk) => chunk.provider !== undefined || chunk.model !== undefined);
}

/**
 * The scan strip and its failed-chunk rows, mounted above the scan results. The strip is one element
 * with the stable class `scan-strip`: running or done state, "chunk n of m", the provider and model
 * that answered, and a Stop button while the scan runs. Below it, one row per failed chunk only: its
 * number, the mapped failure message, a Retry button that re-runs just that chunk, and a Details
 * disclosure with the code and the provider outcomes. Waiting, running and done chunks have no row.
 */
export function renderScanStrip(props: ScanStripProps): HTMLElement {
  const wrap = el("div", undefined, "scan-strip-wrap");
  const strip = el("div", undefined, "scan-strip");
  const failedChunks = props.chunks.filter((chunk) => chunk.state === "failed");
  const failed = !props.running && (props.failed === true || failedChunks.length > 0);
  const stateText = props.running
    ? PIN_TEXT.scanning
    : props.stopped === true
      ? PIN_TEXT.stopped
      : failed
        ? PIN_TEXT.failed
        : PIN_TEXT.done;
  const parts: HTMLElement[] = [el("span", stateText, "scan-strip-state")];
  // The label is the last chunk with a place among the extracted chunks: a skipped chunk has none.
  const placed = props.chunks.filter((chunk) => chunk.position !== undefined);
  const latest = placed[placed.length - 1];
  if (latest !== undefined) {
    parts.push(el("span", `${PIN_TEXT.chunk} ${latest.position} ${PIN_TEXT.of} ${latest.total}`, "scan-strip-chunk"));
  }
  // A partly failed scan says how many chunks succeeded of the total, next to the failed rows.
  const succeeded = props.chunks.filter((chunk) => chunk.state === "done").length;
  if (failedChunks.length > 0 && succeeded > 0 && latest !== undefined) {
    parts.push(el("span", `${succeeded} ${PIN_TEXT.of} ${latest.total} ${FAILURE_PENDING_COPY.succeededCount}`, "scan-strip-succeeded"));
  }
  const answered = answeredChunk(props.chunks);
  if (answered !== undefined) {
    const provider = answered.provider ?? "";
    const model = answered.model ?? "";
    parts.push(el("span", `${PIN_TEXT.provider}: ${provider} ${PIN_TEXT.model}: ${model}`, "scan-strip-model"));
  }
  // Parts are separated by a text node, so the strip reads "Scan done · chunk 1 of 1" as text.
  parts.forEach((part, position) => {
    if (position > 0) strip.append(document.createTextNode(STRIP_SEPARATOR));
    strip.append(part);
  });
  if (props.running) strip.append(button(PIN_TEXT.stop, props.onStop, "scan-stop"));
  if (failed && props.onRetryScan !== undefined) strip.append(button(PIN_TEXT.retry, props.onRetryScan, "scan-retry-scan"));
  if (failedChunks.length > 0 && props.onRetryFailed !== undefined) {
    strip.append(button(STRIP_PENDING_COPY.retryFailed, props.onRetryFailed, "scan-retry-failed"));
  }
  wrap.append(strip);
  if (failed && props.errorText !== undefined) wrap.append(el("p", props.errorText, "banner err"));
  if (failedChunks.length > 0) {
    wrap.append(el("p", `${failedChunks.length} ${STRIP_PENDING_COPY.failedCount}`, "scan-failed-count"));
    const list = el("ul", undefined, "scan-failed");
    for (const chunk of failedChunks) {
      const item = el("li", undefined, "scan-failed-chunk");
      const message = failureMessage(
        chunk.failedCode ?? UNKNOWN_FAILURE_CODE,
        providerOutcomes(chunk.failedDetail ?? []),
        props.engineMissing ?? null,
      );
      if (chunk.position !== undefined) {
        item.append(el("span", `${PIN_TEXT.chunk} ${chunk.position} ${PIN_TEXT.of} ${chunk.total}`, "scan-failed-number"));
      }
      item.append(el("span", message.message, "scan-failed-reason"));
      item.append(button(PIN_TEXT.retry, () => props.onRetryChunk(chunk.chunkId), "scan-retry"));
      item.append(detailsDisclosure(message.details));
      list.append(item);
    }
    wrap.append(list);
  }
  if (failed && props.failureDetails !== undefined) wrap.append(detailsDisclosure(props.failureDetails));
  return wrap;
}
