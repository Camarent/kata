import type { Schemas } from "./generated/coreApi";

/**
 * The provider error reasons the add-on shows, one list from the add-on to the panel. Each reason has one
 * copy in PROVIDER_REASON_COPY (ui/strings.ts), except secret_blocked, whose copy is FAILURE_PENDING_COPY.
 */
export const PROVIDER_REASONS = [
  "no_credit",
  "key_rejected",
  "model_not_found",
  "too_large",
  "secret_blocked",
  "offline",
  "permission_missing",
] as const satisfies readonly Schemas["FailureReason"][];

/** One provider error reason, derived from PROVIDER_REASONS. */
export type ProviderReason = (typeof PROVIDER_REASONS)[number];
