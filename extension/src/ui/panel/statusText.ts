// Text of the panel status line. The inventory (ui/strings.ts) has no entry for these lines.
import type { PanelStatus, ScanFailure } from "../../sidepanelState";
import { failureMessage, type FailureMessage } from "../failureMessages";

/** Reason a scan or panel call failed. */
export type ErrorReason = "timeout" | "auth" | "failed";

/** User-facing text for the timeout and auth reasons. */
const ERROR_TEXT: Record<Exclude<ErrorReason, "failed">, string> = {
  timeout: "Core did not answer in time",
  auth: "Sign-in failed or expired",
};

/** Failure code of a failed scan whose job stored no code: the unknown copy. */
const UNKNOWN_FAILURE_CODE = "unknown";

/** Message and copyable details of a failed scan: the failed job's code and outcomes, or the unknown copy. */
export function scanFailureCopy(failure: ScanFailure | undefined): FailureMessage {
  return failureMessage(failure?.code ?? UNKNOWN_FAILURE_CODE, failure?.detail);
}

/** Status line text while a scan runs. */
const SCANNING_TEXT = "scanning";

/** Status line text for a scan that returned part of its blocks. */
function partialText(done: number, total: number): string {
  return `partial: ${done} of ${total}`;
}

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
      if (status.reason === "failed") {
        return scanFailureCopy(status.failure).message;
      }
      return ERROR_TEXT[status.reason];
    case "notice":
      return status.text;
  }
}
