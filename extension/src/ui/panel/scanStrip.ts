import type { ScanChunkState } from "../../conceptScan";
import type { ModelhostFailureDetail } from "../../coreClient";
import type { ScanGraphInput } from "../../coreClientGraph";
import type { EngineMissing } from "../../engineStatus";
import type { ScanLeftOut } from "../../sidepanelState";
import { button, el } from "../dom";
import { type FailureAction, type FailureMessage, failureMessage, type LeftOutKind, leftOutText, providerOutcomes } from "../failureMessages";
import { PIN_TEXT, SCAN_STATUS_COPY, STRIP_PENDING_COPY } from "../strings";
import { type FailureDetailsContext, renderFailureDetails } from "./failureDetails";

// The inventory (ui/strings.ts) pins every TEXT_ array, so the strip reads its words from PIN_TEXT.

/** Text between the parts of the strip line (state, progress, model). */
const STRIP_SEPARATOR = " · ";

/** Failure code shown for a failed chunk whose job stored no code: the unknown copy. */
const UNKNOWN_FAILURE_CODE = "unknown";

/** The left-out kinds in the order their lines appear under the strip. */
const LEFT_OUT_KINDS: readonly LeftOutKind[] = ["secretBlocks", "badLines", "unseen", "notPicked"];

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
  /** Opens the Settings page the failure's next step names; shown on the error when errorAction is set. */
  onOpenSettings?: (page: FailureAction) => void;
  /** Copyable details of the failed scan's job (code, provider outcomes); shown only on a failed scan. */
  failureDetails?: string;
  /** Context lines of the whole-failure details: job id and time, each when known. A chunk line appears only on a per-chunk row. */
  failureContext?: FailureDetailsContext;
  /** The failed scan's error text; shown under the status line, before the Details disclosure. */
  errorText?: string;
  /** The next step the failure names: its Settings page; the action adds the Open Settings button to the error. */
  errorAction?: FailureAction;
  /** The engine note the last failed job stored; a no_engine chunk row reads its images copy when it is "images". */
  engineMissing?: EngineMissing | null;
  /** Parts the finished scan left out; one line per non-zero count, under the failed rows. */
  leftOut?: ScanLeftOut;
  /** Page-graph parts whose read failed: each gets a row in the failed-chunk list with its own Retry. */
  graphPartFailures?: readonly ScanGraphInput[];
  /** Queues one failed graph part again by its index; the Retry of a graph part row. */
  onGraphPartRetry?: (partIndex: number) => void;
  /** The fatal reason that stopped the scan; a failed part with this code has no row of its own, the banner names it. */
  fatalCode?: string;
}

/** Message, details and action of one failed part, as its row and the banner read them. */
function chunkFailureMessage(chunk: ScanStripChunk, engineMissing: EngineMissing | null | undefined): FailureMessage {
  return failureMessage(chunk.failedCode ?? UNKNOWN_FAILURE_CODE, providerOutcomes(chunk.failedDetail ?? []), engineMissing ?? null);
}

/** One failed graph part's row: its number of the page's parts, the failure text and Retry for that part only. */
function graphPartRow(part: ScanGraphInput, onRetry: (partIndex: number) => void): HTMLElement {
  const item = el("li", undefined, "scan-failed-chunk");
  item.append(el("span", `${STRIP_PENDING_COPY.graphPart} ${part.partIndex + 1} ${PIN_TEXT.of} ${part.partTotal}`, "scan-failed-number"));
  item.append(el("span", STRIP_PENDING_COPY.graphPartFailed, "scan-failed-reason"));
  item.append(button(PIN_TEXT.retry, () => onRetry(part.partIndex), "scan-retry"));
  return item;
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

/** The count line of failed parts: the singular form for one, the plural for any other count. */
function failedCountText(failed: number): string {
  return `${failed} ${failed === 1 ? STRIP_PENDING_COPY.failedOne : STRIP_PENDING_COPY.failedMany}`;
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
  // One failed chunk has its own row Retry, so the retry-all button needs two or more.
  if (partial && failedChunks.length >= 2 && props.onRetryFailed !== undefined) {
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
  // With no part done and no error of its own, the banner names the first failed part's reason and its next step.
  const firstFailed = failedChunks[0];
  const firstFailedMessage = firstFailed !== undefined && succeeded === 0 ? chunkFailureMessage(firstFailed, props.engineMissing) : undefined;
  const banner = props.errorText !== undefined ? { message: props.errorText, action: props.errorAction } : firstFailedMessage;
  if (failed && banner !== undefined) {
    const error = errorBanner(banner.message);
    const openSettings = props.onOpenSettings;
    const settingsPage = banner.action;
    if (settingsPage !== undefined && openSettings !== undefined) {
      error.append(button(SCAN_STATUS_COPY.openSettings, () => openSettings(settingsPage), "scan-open-settings"));
    }
    wrap.append(error);
  }
  // A graph part row needs its Retry handler; without one the parts get no row.
  const onRetryPart = props.onGraphPartRetry;
  const graphParts = onRetryPart === undefined ? [] : (props.graphPartFailures ?? []);
  if (partial) wrap.append(el("p", failedCountText(failedChunks.length), "scan-failed-count"));
  // Parts that failed with the fatal reason are named by the banner, so they get no row of their own.
  // A lone failed part keeps its row even when fatal: that row is the only control that retries it.
  const rowChunks = failedChunks.length === 1 ? failedChunks : failedChunks.filter((chunk) => props.fatalCode === undefined || chunk.failedCode !== props.fatalCode);
  if (partial || graphParts.length > 0) {
    const list = el("ul", undefined, "scan-failed");
    for (const chunk of partial ? rowChunks : []) {
      const item = el("li", undefined, "scan-failed-chunk");
      const message = chunkFailureMessage(chunk, props.engineMissing);
      const chunkContext: FailureDetailsContext = chunk.position === undefined ? {} : { chunk: `${chunk.position} ${PIN_TEXT.of} ${chunk.total}` };
      if (chunk.position !== undefined) {
        item.append(el("span", `${STRIP_PENDING_COPY.partLabel} ${chunk.position} ${PIN_TEXT.of} ${chunk.total}`, "scan-failed-number"));
      }
      item.append(el("span", message.message, "scan-failed-reason"));
      item.append(button(PIN_TEXT.retry, () => props.onRetryChunk(chunk.chunkId), "scan-retry"));
      item.append(renderFailureDetails(message.details, chunkContext));
      list.append(item);
    }
    for (const part of graphParts) list.append(graphPartRow(part, (partIndex) => onRetryPart?.(partIndex)));
    wrap.append(list);
  }
  if (props.leftOut !== undefined) {
    for (const kind of LEFT_OUT_KINDS) {
      const count = props.leftOut[kind];
      if (count > 0) wrap.append(el("p", leftOutText(kind, count), "scan-left-out"));
    }
  }
  if (failed && props.failureDetails !== undefined) {
    wrap.append(renderFailureDetails(props.failureDetails, props.failureContext ?? {}));
  }
  return wrap;
}
