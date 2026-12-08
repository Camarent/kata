// Text of the panel status line. The inventory (ui/strings.ts) has no entry for these lines.
import type { PanelStatus } from "../../sidepanelState";
import { failureMessage } from "../failureMessages";

/** Reason a scan or panel call failed. */
export type ErrorReason = "timeout" | "auth" | "failed";

/** User-facing text for each error reason. The failed reason reads the unknown row of the failure table. */
const ERROR_TEXT: Record<ErrorReason, string> = {
  timeout: "Core did not answer in time",
  auth: "Sign-in failed or expired",
  failed: failureMessage("unknown").message,
};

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
      return ERROR_TEXT[status.reason];
    case "notice":
      return status.text;
  }
}
