import { button, el } from "../dom";
import { SCAN_STATUS_COPY } from "../strings";
import { errorDetailLine, type FailureError } from "../failureMessages";

/** Context lines shown under the failure text; each one is optional and skipped when absent. */
export type FailureDetailsContext = {
  jobId?: string;
  time?: string;
  chunk?: string;
  error?: FailureError;
};

/** Lines for the context fields that are set, in a fixed order. */
function contextLines(context: FailureDetailsContext): string[] {
  const labels = SCAN_STATUS_COPY.detailLabel;
  const lines: string[] = [];
  if (context.jobId !== undefined) lines.push(`${labels.job}: ${context.jobId}`);
  if (context.time !== undefined) lines.push(`${labels.time}: ${context.time}`);
  if (context.chunk !== undefined) lines.push(`${labels.chunk}: ${context.chunk}`);
  // An error with no message has no text to copy: its line is skipped, like an unset field.
  if (context.error !== undefined && context.error.message !== "") lines.push(errorDetailLine(context.error));
  return lines;
}

/**
 * A collapsed details block for a failed scan: the failure text and its context lines in a pre, and a Copy
 * button. Copy writes the same body the pre shows, then the button reads Copied. A clipboard that
 * refuses the write leaves the label as Copy and logs the error.
 */
export function renderFailureDetails(text: string, context: FailureDetailsContext): HTMLElement {
  const details = el("details", undefined, "scan-failed-details");
  details.append(el("summary", SCAN_STATUS_COPY.details));
  const body = [text, ...contextLines(context)].join("\n");
  details.append(el("pre", body));
  const copyButton = button(SCAN_STATUS_COPY.copy, () => {
    navigator.clipboard
      .writeText(body)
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
