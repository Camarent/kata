import type { EngineMissing } from "../engineStatus";
import type { ScanUsage } from "../scanUsage";
import { TEXT_CLOUD_KEY } from "./strings";

/** UI text of the Scan tab's graph state: the loading line shown while the page's concepts are read or queued. */

export const SCAN_STATE_STRINGS = {
  loadingConcepts: "Loading concepts...",
  /** Lead of the line shown while the stored engine note says no engine ran for matching. */
  matchPaused: "Matching concepts is paused.",
} as const;

/** The Scan tab's usage line of the last scan: the model calls it made and the tokens they used. */
export function scanUsageText(usage: ScanUsage): string {
  return `${usage.calls} model calls, ${usage.inputTokens} input tokens, ${usage.outputTokens} output tokens`;
}

/** Missing-note text for each reason no engine ran; "both" names the local model and the cloud key. */
export const ENGINE_MISSING_TEXT: Record<EngineMissing, string> = {
  local: TEXT_CLOUD_KEY.engineMissingLocal,
  cloud: TEXT_CLOUD_KEY.engineMissingCloud,
  both: TEXT_CLOUD_KEY.engineMissingBoth,
  permission: TEXT_CLOUD_KEY.engineMissingPermission,
  local_permission: TEXT_CLOUD_KEY.engineMissingLocalPermission,
  images: TEXT_CLOUD_KEY.engineMissingImages,
};
