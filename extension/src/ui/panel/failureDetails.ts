import { button, el } from "../dom";
import { SCAN_STATUS_COPY } from "../strings";

/** Context lines shown under the failure text; each one is optional and skipped when absent. */
export type FailureDetailsContext = {
  jobId?: string;
  time?: string;
  chunk?: string;
};

const CONTEXT_LABEL = {
  jobId: "Job",
  time: "Time",
  chunk: "Chunk",
} as const;

/** Lines for the context fields that are set, in a fixed order. */
function contextLines(context: FailureDetailsContext): string[] {
  const lines: string[] = [];
  if (context.jobId !== undefined) lines.push(`${CONTEXT_LABEL.jobId}: ${context.jobId}`);
  if (context.time !== undefined) lines.push(`${CONTEXT_LABEL.time}: ${context.time}`);
  if (context.chunk !== undefined) lines.push(`${CONTEXT_LABEL.chunk}: ${context.chunk}`);
  return lines;
}

/**
 * A collapsed details block for a failed scan: the failure text and its context lines in a pre, and a Copy
 * button. Copy writes only the failure text to the clipboard, then the button reads Copied. A clipboard that
 * refuses the write leaves the label as Copy and logs the error.
 */
export function renderFailureDetails(text: string, context: FailureDetailsContext): HTMLElement {
  const details = el("details", undefined, "scan-failed-details");
  details.append(el("summary", SCAN_STATUS_COPY.details));
  const body = [text, ...contextLines(context)].join("\n");
  details.append(el("pre", body));
  const copyButton = button(SCAN_STATUS_COPY.copy, () => {
    navigator.clipboard
      .writeText(text)
      .then(() => {
        copyButton.textContent = SCAN_STATUS_COPY.copied;
      })
      .catch((err: unknown) => {
        console.error(err);
      });
  }, "scan-copy");
  details.append(copyButton);
  return details;
}
