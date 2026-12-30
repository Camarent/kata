import type { EngineMissing } from "../engineStatus";
import { moneyText, tokensText } from "../prices";
import type { ScanUsage } from "../scanUsage";
import { TEXT_CLOUD_KEY } from "./strings";

/** UI text of the Scan tab's graph state: the loading line shown while the page's concepts are read or queued. */

export const SCAN_STATE_STRINGS = {
  loadingConcepts: "Loading concepts...",
  /** Lead of the line shown while the stored engine note says no engine ran for matching. */
  matchPaused: "Matching concepts is paused.",
} as const;

/**
 * The Scan tab's usage line: `This scan: 12 calls, 34k tokens, $0.08` for a first scan, `Changed parts: ...` for a rescan.
 * The money part is left out when no model of the scan is priced; unpriced tokens follow the money when both show.
 */
export function scanUsageText(usage: ScanUsage): string {
  const lead = usage.kind === "scan" ? "This scan" : "Changed parts";
  const parts = [`${usage.calls} calls`, tokensText(usage.tokens)];
  if (usage.usd !== null) parts.push(moneyText(usage.usd));
  const line = `${lead}: ${parts.join(", ")}`;
  if (usage.usd === null || usage.unpricedTokens === 0) return line;
  return `${line} + ${tokensText(usage.unpricedTokens)} unpriced`;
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
