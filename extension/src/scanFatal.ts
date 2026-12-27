import type { ModelhostFailureDetail } from "./coreClient";
import { isFatalReason } from "./fatalReason";
import type { PanelState, ScanFailure } from "./sidepanelState";
import { providerOutcomes } from "./ui/failureMessages";

/** The stored code and per-provider detail of a failed graph part. */
type GraphPartFailure = { code?: string | undefined; detail?: readonly ModelhostFailureDetail[] | undefined };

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

/** Clears the scan's fatal failure once no chunk and no graph part is left failed with a fatal reason. */
export function clearResolvedFatal(state: PanelState): void {
  if (!fatalChunkLeft(state) && (state.fatalGraphParts ?? []).length === 0) state.scanFatal = undefined;
}

/**
 * Records the failed parts of a graph read: the parts with a fatal reason are the scan's fatal parts, and the
 * first of them (in the order given) sets the scan's fatal failure.
 */
export function recordGraphReadFatals(
  state: PanelState,
  failedParts: ReadonlyArray<{ input: { partIndex: number }; failure: GraphPartFailure }>,
): void {
  const fatalParts = failedParts.flatMap((part) => {
    const failure = scanFatalOf(part.failure.code, part.failure.detail);
    return failure === undefined ? [] : [{ partIndex: part.input.partIndex, failure }];
  });
  state.fatalGraphParts = fatalParts.map((part) => part.partIndex);
  if (fatalParts[0] !== undefined) state.scanFatal = fatalParts[0].failure;
}

/**
 * Records the outcome of one graph part retry: the part stays a fatal part when its failure has a fatal reason
 * (and then sets the scan's fatal failure); a done or non-fatal outcome passes `failure` as undefined or non-fatal
 * and clears the fatal failure once nothing is left failed with a fatal reason.
 */
export function recordGraphPartRetry(state: PanelState, partIndex: number, failure: GraphPartFailure | undefined): void {
  const otherFatal = (state.fatalGraphParts ?? []).filter((fatalPart) => fatalPart !== partIndex);
  const fatal = failure === undefined ? undefined : scanFatalOf(failure.code, failure.detail);
  state.fatalGraphParts = fatal === undefined ? otherFatal : [...otherFatal, partIndex];
  if (fatal !== undefined) state.scanFatal = fatal;
  else clearResolvedFatal(state);
}
