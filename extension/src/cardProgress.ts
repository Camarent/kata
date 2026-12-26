import type { ScanChunkState } from "./conceptScan";
import { FINAL_CHUNK_STATES, isScanProgressMessage, scanEnded, startsScan } from "./messages";
import type { ScanProgress, ScanStatus } from "./ui/card/cardScan";

/** What the scan progress listener needs from the card host: shared state as getters, repaint as a callback. */
interface ProgressDeps {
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
  let runningChunk: number | undefined;
  // Progress reaches the pin and repaints the scan card while it is the shown screen. Any scan on this tab counts,
  // whether the card or the panel started it: the pin follows the page's scan, not only its own. A failed chunk is
  // no status here; the scan's reply decides failed or done once all chunks are in.
  const onProgress = (message: unknown): void => {
    if (deps.isDisposed() || !isScanProgressMessage(message)) return;
    if (startsScan(message, chunkStates, message.total)) {
      // The first event of a new scan: drop the previous scan's chunks and provenance.
      chunkStates.clear();
      lastProvider = undefined;
      lastModel = undefined;
      runningChunk = undefined;
    }
    chunkStates.set(message.chunkId, message.state);
    // A chunk's running event carries no provider or model; the last answering chunk's do.
    if (message.provider !== undefined) lastProvider = message.provider;
    if (message.model !== undefined) lastModel = message.model;
    // Chunks run in parallel: the label names the latest chunk that started, so a chunk that finishes later does not move it back.
    if (message.state === "running" && message.position !== undefined) runningChunk = message.position;
    // The chunk label is the chunk's place among the extracted chunks; a skipped chunk has none, so no label.
    const progress: ScanProgress = { total: message.total };
    if (runningChunk !== undefined) progress.chunk = runningChunk;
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

/** The runtime message listener the progress uses: adds the listener, removes it when given a remover. */
interface ProgressSource {
  addListener(listener: (message: unknown) => void): void;
  removeListener?(listener: (message: unknown) => void): void;
}

/** Hears the scan progress of the page's runtime; returns the removal of the listener (a no-op without a source). */
export function watchProgress(source: ProgressSource | undefined, deps: ProgressDeps): () => void {
  if (source === undefined) return () => undefined;
  const { onProgress } = createProgress(deps);
  source.addListener(onProgress);
  return () => source.removeListener?.(onProgress);
}
