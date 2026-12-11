import type { ScanChunkState } from "./conceptScan";
import { FINAL_CHUNK_STATES, isScanProgressMessage, scanEnded } from "./messages";
import type { ScanProgress, ScanStatus } from "./ui/card/cardScan";

/** What the scan progress listener needs from the card host: shared state as getters, repaint as a callback. */
export interface ProgressDeps {
  isDisposed(): boolean;
  isScanShown(): boolean;
  /** Repaints the shown scan card with the progress status; a joke cloud beside it survives the repaint. */
  repaintScan(status: ScanStatus): void;
  onScanStatus?(status: ScanStatus): void;
}

/** Owns the chunk states and provenance of the running scan and maps its progress messages to statuses. */
export function createProgress(deps: ProgressDeps): { onProgress(message: unknown): void } {
  const chunkStates = new Map<number, ScanChunkState>();
  let lastProvider: string | undefined;
  let lastModel: string | undefined;
  // Progress reaches the pin and repaints the scan card while it is the shown screen. Any scan on this tab counts,
  // whether the card or the panel started it: the pin follows the page's scan, not only its own. A failed chunk is
  // no status here; the scan's reply decides failed or done once all chunks are in.
  const onProgress = (message: unknown): void => {
    if (deps.isDisposed() || !isScanProgressMessage(message)) return;
    if (message.state === "waiting" && message.index === 0) {
      // The first event of a new scan: drop the previous scan's chunks and provenance.
      chunkStates.clear();
      lastProvider = undefined;
      lastModel = undefined;
    }
    chunkStates.set(message.chunkId, message.state);
    // A chunk's running event carries no provider or model; the last answering chunk's do.
    if (message.provider !== undefined) lastProvider = message.provider;
    if (message.model !== undefined) lastModel = message.model;
    const progress: ScanProgress = { chunk: message.index + 1, total: message.total };
    if (lastProvider !== undefined) progress.provider = lastProvider;
    if (lastModel !== undefined) progress.model = lastModel;
    const status: ScanStatus = { kind: "scanning", progress };
    deps.onScanStatus?.(status);
    if (deps.isScanShown()) deps.repaintScan(status);
    // A chunk event that leaves every chunk in a final state ends the scan: the pin reads done, as the reply would
    // (no counts here, so the empty kind, which the pin maps to done like a finished scan).
    if (FINAL_CHUNK_STATES.includes(message.state) && scanEnded([...chunkStates.values()], message.total)) {
      deps.onScanStatus?.({ kind: "empty" });
    }
  };
  return { onProgress };
}
