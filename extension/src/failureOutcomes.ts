import type { Schemas } from "./generated/coreApi";

/** The core's provider outcome union, as the generated API schema types it. */
type CoreOutcome = Schemas["ProviderOutcome"]["outcome"];

/**
 * Fixed outcome vocabulary of a provider in a failed job's detail. Mirrors core failure.py FailureOutcome.
 * Every entry must be a core outcome (`satisfies`), and ALL_CORE_OUTCOMES_LISTED fails to compile while a core outcome is missing.
 * Free text is never accepted by the failure copy; the core client drops a detail entry whose outcome is not listed here.
 */
export const FAILURE_OUTCOMES = [
  "not_configured",
  "class_not_allowed",
  "skipped",
  "no_vision",
  "timeout",
  "unreachable",
  "model_error",
  "parse_error",
  "no_cloud_key",
  "unavailable",
  "no_engine",
  "secret_blocked",
  "no_credit",
  "key_rejected",
  "model_not_found",
  "too_large",
  "offline",
  "permission_missing",
] as const satisfies readonly CoreOutcome[];

export type FailureOutcome = (typeof FAILURE_OUTCOMES)[number];

/** Compile check: `true` only when every core outcome is in FAILURE_OUTCOMES; a new core outcome turns this into a type error. */
export const ALL_CORE_OUTCOMES_LISTED: [Exclude<CoreOutcome, FailureOutcome>] extends [never] ? true : false = true;

export function isFailureOutcome(value: string): value is FailureOutcome {
  return FAILURE_OUTCOMES.some((known) => known === value);
}
