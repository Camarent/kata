/**
 * The posted verdict of a leased call that got no answer: the reason and the missing note of the failed call,
 * read from what the chain's entries found.
 */

import type { RelayAttempt, RelayFailureReason, RelayRouteEntry } from "./coreClientRelay";
import type { EngineMissing } from "./engineStatus";
import type { SkipCause } from "./routeLocal";

/** With several failed entries, the first of these found in the attempts is posted; otherwise all_failed. */
const FINAL_REASON_PRIORITY: readonly RelayFailureReason[] = [
  "no_credit",
  "key_rejected",
  "model_not_found",
  "permission_missing",
  "no_key",
];

/** No entry ran: no_engine; one ran: its reason; two or more ran and all failed: the priority reason or all_failed. */
function finalReason(attempts: readonly RelayAttempt[]): RelayFailureReason {
  const [first, ...rest] = attempts;
  if (first === undefined) return "no_engine";
  if (rest.length === 0) return first.reason;
  return (
    FINAL_REASON_PRIORITY.find((reason) =>
      attempts.some((attempt) => attempt.reason === reason),
    ) ?? "all_failed"
  );
}

/** What the entries that ran found, for the missing note of a failed call. */
export interface RouteFacts {
  skips: Set<SkipCause>;
  localDown: boolean;
  localNoModel: boolean;
  /** The reason of a local model that answered with a failure; null when no local model answered. */
  localReached: RelayFailureReason | null;
}

/** The posted reason of a failed call and its missing note (absent when the table gives none). */
export interface RouteVerdict {
  reason: RelayFailureReason;
  missing?: EngineMissing;
}

/**
 * The posted reason and missing note of a failed call with no answer. The first line that fits wins;
 * the lines about a local server that answered with a failure come last.
 */
export function verdictOf(
  facts: RouteFacts,
  chain: readonly RelayRouteEntry[],
  attempts: readonly RelayAttempt[],
  keyStored: boolean,
): RouteVerdict {
  if (facts.localReached === null) {
    if (facts.skips.has("permission"))
      return { reason: "no_engine", missing: "local_permission" };
    // An image request no cloud setup reads (none tried) is named as the images.
    if (facts.skips.has("images") && (!keyStored || attempts.length === 0))
      return { reason: "no_engine", missing: "images" };
    if (attempts.some((attempt) => attempt.reason === "permission_missing"))
      return { reason: "permission_missing", missing: "permission" };
    const hasCloud = chain.some((entry) => entry.engine === "cloud");
    // A local-only chain with its server down falls through to local_unreachable below.
    if (!keyStored && hasCloud && (facts.localDown || facts.localNoModel))
      return { reason: "no_engine", missing: "both" };
    const hasLocal = chain.some((entry) => entry.engine === "local");
    if (
      !keyStored &&
      chain.length > 0 &&
      (!hasLocal || facts.skips.has("cloud_only"))
    )
      return { reason: "no_key", missing: "cloud" };
    const localOnly = chain.length > 0 && !hasCloud;
    if (localOnly && facts.localDown)
      return { reason: "local_unreachable", missing: "local" };
    if (attempts.length === 0) return { reason: "no_engine", missing: "both" };
  } else if (!keyStored) {
    return { reason: facts.localReached };
  }
  const reason = finalReason(attempts);
  if (reason === "permission_missing") return { reason, missing: "permission" };
  if (reason === "no_key") return { reason, missing: "cloud" };
  return { reason };
}
