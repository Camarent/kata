import type { ModelhostFailureDetail } from "./coreClient";
import { isFatalReason } from "./fatalReason";
import type { PanelState, ScanFailure } from "./sidepanelState";
import { providerOutcomes } from "./ui/failureMessages";

/**
 * The fatal failure a stored code and detail make, or undefined when the code is absent or not a fatal reason.
 * The failure keeps the stored code and its provider outcomes.
 */
export function scanFatalOf(code: string | undefined, detail: readonly ModelhostFailureDetail[] | undefined): ScanFailure | undefined {
  if (code === undefined || !isFatalReason(code)) return undefined;
  return { code, detail: providerOutcomes(detail ?? []) };
}

/** True while a chunk of the scan stays failed with a fatal reason. */
function fatalChunkLeft(state: PanelState): boolean {
  return (
    state.scan?.chunks.some((chunk) => chunk.state === "failed" && scanFatalOf(chunk.failedCode, chunk.failedDetail) !== undefined) ??
    false
  );
}

/** Clears the scan's fatal failure once no chunk is left failed with a fatal reason. */
export function clearResolvedFatal(state: PanelState): void {
  if (!fatalChunkLeft(state)) state.scanFatal = undefined;
}
