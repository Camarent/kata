// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import { SCAN_EXTRACT_WINDOW } from "../src/conceptScan";
import type { PanelState } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelHandlers } from "../src/types";

/**
 * Retry failed chunks (the strip's retry-all button) runs the single-chunk retry through a window of
 * SCAN_EXTRACT_WINDOW calls in flight, not all at once.
 */

/** A retry that settles only when the test says so; it records how many retries are open at once. */
function controllableRetry() {
  const pending: Array<{ chunkId: number; resolve: () => void }> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const retry = vi.fn((chunkId: number) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise<void>((resolve) => {
      pending.push({
        chunkId,
        resolve: () => {
          inFlight -= 1;
          resolve();
        },
      });
    });
  });
  return {
    retry,
    pending,
    maxInFlight: () => maxInFlight,
  };
}

/** Ten failed chunks and one done chunk, so the strip shows Retry failed chunks (a partial failure). */
function partialState(failedCount: number): PanelState {
  const chunks = Array.from({ length: failedCount }, (_, chunkId) => ({
    chunkId,
    state: "failed" as const,
    position: chunkId + 1,
    total: failedCount + 1,
    failedCode: "relay_timeout",
  }));
  chunks.push({ chunkId: failedCount, state: "done", position: failedCount + 1, total: failedCount + 1 });
  return {
    session: null,
    status: { kind: "idle" },
    scan: { running: false, chunks },
  } as unknown as PanelState;
}

function handlersWith(onScanRetryChunk: PanelHandlers["onScanRetryChunk"]): PanelHandlers {
  return { onScanRetryChunk } as unknown as PanelHandlers;
}

/** Let queued microtasks run so the window can start the next retry. */
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe("retry failed chunks stops once a retry ends with a fatal reason", () => {
  it("starts no further retry after the scan's fatal reason is set", async () => {
    // Arrange: more failed chunks than the window holds; the window's first retries are in flight.
    const state = partialState(SCAN_EXTRACT_WINDOW + 3);
    const control = controllableRetry();
    const tab = renderScanTab(state, handlersWith(control.retry));
    tab.querySelector<HTMLButtonElement>(".scan-retry-failed")?.click();
    await flush();
    expect(control.retry).toHaveBeenCalledTimes(SCAN_EXTRACT_WINDOW);
    // Act: the first retry ends with a fatal reason, then the open retries end.
    state.scanFatal = { code: "no_credit", detail: [] };
    for (const call of control.pending.splice(0)) call.resolve();
    await flush();
    // Assert: no retry beyond the window ran.
    expect(control.retry).toHaveBeenCalledTimes(SCAN_EXTRACT_WINDOW);
  });
});

describe("retry failed chunks runs inside the scan window", () => {
  it("never has more than SCAN_EXTRACT_WINDOW retries in flight, and calls each failed chunk once", async () => {
    // Arrange: ten failed chunks behind the retry-all button.
    const control = controllableRetry();
    const tab = renderScanTab(partialState(10), handlersWith(control.retry));
    // Act: press Retry failed chunks.
    tab.querySelector<HTMLButtonElement>(".scan-retry-failed")?.click();
    await flush();
    // Assert: the window is full and no more.
    expect(control.maxInFlight()).toBe(SCAN_EXTRACT_WINDOW);
    expect(control.retry).toHaveBeenCalledTimes(SCAN_EXTRACT_WINDOW);
    // Act: settle the open retries one by one until all ten have run.
    while (control.retry.mock.calls.length < 10 || control.pending.length > 0) {
      for (const call of control.pending.splice(0)) call.resolve();
      await flush();
    }
    // Assert: every failed chunk called once, never over the window.
    const calledIds = control.retry.mock.calls.map(([chunkId]) => chunkId).sort((a, b) => a - b);
    expect(calledIds).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(control.maxInFlight()).toBeLessThanOrEqual(SCAN_EXTRACT_WINDOW);
  });

  it("keeps retrying the remaining chunks after one retry rejects", async () => {
    // Arrange: the first retry will reject; the rest settle at once.
    const retry = vi.fn((chunkId: number) => (chunkId === 0 ? Promise.reject(new Error("relay down")) : Promise.resolve()));
    const tab = renderScanTab(partialState(10), handlersWith(retry));
    // Act
    tab.querySelector<HTMLButtonElement>(".scan-retry-failed")?.click();
    await flush();
    // Assert: all ten failed chunks were tried despite the rejection.
    expect(retry).toHaveBeenCalledTimes(10);
  });
});
