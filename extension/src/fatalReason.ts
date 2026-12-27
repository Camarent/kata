/**
 * The failure codes a repeat call gets again: no credit, a rejected key, a missing model or permission, no
 * engine, no cloud key. A scan stops on one of them instead of sending more calls.
 */
const FATAL_REASONS: ReadonlySet<string> = new Set([
  "no_credit",
  "key_rejected",
  "model_not_found",
  "permission_missing",
  "no_cloud_key",
  "no_engine",
]);

/** True when a repeat call fails with `code` again; false for any other code and for no code. */
export function isFatalReason(code: string | undefined): boolean {
  return code !== undefined && FATAL_REASONS.has(code);
}
