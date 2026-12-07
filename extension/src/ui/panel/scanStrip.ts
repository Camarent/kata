import type { ScanChunkState } from "../../conceptScan";
import { button, el } from "../dom";
import { PIN_TEXT } from "../strings";

// The inventory (ui/strings.ts) pins every TEXT_ array, so the strip reads its words from PIN_TEXT.

/** Text between the parts of the strip line (state, chunk, model). */
const STRIP_SEPARATOR = " · ";

/** Latest progress of one scan chunk, as the strip shows it. */
export interface ScanStripChunk {
  chunkId: number;
  state: ScanChunkState;
  index: number;
  total: number;
  provider?: string;
  model?: string;
  failedReason?: string;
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
}

/** The chunk that answered with a provider or model: the latest such chunk. */
function answeredChunk(chunks: ScanStripChunk[]): ScanStripChunk | undefined {
  return [...chunks].reverse().find((chunk) => chunk.provider !== undefined || chunk.model !== undefined);
}

/**
 * The scan strip and its failed-chunk rows, mounted above the scan results. The strip is one element
 * with the stable class `scan-strip`: running or done state, "chunk n of m", the provider and model
 * that answered, and a Stop button while the scan runs. Below it, one row per failed chunk only, with
 * the reason and a Retry button that re-runs just that chunk; waiting, running and done chunks have
 * no row.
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
  const latest = props.chunks[props.chunks.length - 1];
  if (latest !== undefined) {
    parts.push(
      // The event index is 0-based (the page block position); the strip counts chunks from 1, as the float menu does.
      el("span", `${PIN_TEXT.chunk} ${latest.index + 1} ${PIN_TEXT.of} ${latest.total}`, "scan-strip-chunk"),
    );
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
  wrap.append(strip);
  if (failedChunks.length > 0) {
    const list = el("ul", undefined, "scan-failed");
    for (const chunk of failedChunks) {
      const item = el("li", undefined, "scan-failed-chunk");
      item.append(el("span", chunk.failedReason ?? "failed", "scan-failed-reason"));
      item.append(button(PIN_TEXT.retry, () => props.onRetryChunk(chunk.chunkId), "scan-retry"));
      list.append(item);
    }
    wrap.append(list);
  }
  return wrap;
}
