// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import type { ScanChunkState } from "../src/conceptScan";
import { createProgress } from "../src/cardProgress";
import type { ScanProgressMessage } from "../src/messages";
import type { ScanStatus } from "../src/ui/card/cardScan";

const TOTAL = 3;

/** Builds a scan progress message for one chunk; `position` is omitted when the chunk has none (a skipped chunk). */
function progressMessage(chunkId: number, state: ScanChunkState, position?: number): ScanProgressMessage {
  return { type: "scan:progress", chunkId, state, index: chunkId, total: TOTAL, position };
}

/** Creates the progress listener with fakes for the card host; the status callback is the one under test. */
function setup() {
  const onScanStatus = vi.fn<(status: ScanStatus) => void>();
  const repaintScan = vi.fn<(status: ScanStatus) => void>();
  const { onProgress } = createProgress({
    isDisposed: () => false,
    isScanShown: () => false,
    repaintScan,
    onScanStatus,
  });
  return { onProgress, onScanStatus };
}

/** The chunk label of the latest status sent to the pin; fails when the latest status is not a scanning status. */
function latestChunk(onScanStatus: ReturnType<typeof setup>["onScanStatus"]): number | undefined {
  const status = onScanStatus.mock.calls.at(-1)?.[0];
  if (status?.kind !== "scanning") throw new Error("latest status is not a scanning status");
  return status.progress.chunk;
}

describe("createProgress running-chunk label", () => {
  it("labels the latest running chunk by its position", () => {
    // Arrange
    const { onProgress, onScanStatus } = setup();
    // Act
    onProgress(progressMessage(0, "waiting"));
    onProgress(progressMessage(0, "running", 1));
    onProgress(progressMessage(1, "running", 2));
    // Assert
    expect(latestChunk(onScanStatus)).toBe(2);
  });

  it("does not move the label back when an earlier chunk finishes later", () => {
    // Arrange
    const { onProgress, onScanStatus } = setup();
    onProgress(progressMessage(0, "waiting"));
    onProgress(progressMessage(1, "waiting"));
    onProgress(progressMessage(0, "running", 1));
    onProgress(progressMessage(1, "running", 2));
    // Act
    onProgress(progressMessage(0, "done", 1));
    // Assert
    expect(latestChunk(onScanStatus)).toBe(2);
  });

  it("leaves the label unset for a skipped chunk with no position before any running event", () => {
    // Arrange
    const { onProgress, onScanStatus } = setup();
    // Act
    onProgress(progressMessage(0, "skipped"));
    // Assert
    expect(latestChunk(onScanStatus)).toBeUndefined();
  });

  it("resets the label when a new scan starts", () => {
    // Arrange
    const { onProgress, onScanStatus } = setup();
    onProgress(progressMessage(0, "waiting"));
    onProgress(progressMessage(1, "waiting"));
    onProgress(progressMessage(1, "running", 2));
    expect(latestChunk(onScanStatus)).toBe(2);
    // Act: a waiting event for a chunk already known starts a new scan
    onProgress(progressMessage(0, "waiting"));
    // Assert
    expect(latestChunk(onScanStatus)).toBeUndefined();
  });
});
