import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderScanStrip, type ScanStripChunk } from "../src/ui/panel/scanStrip";
import { STRIP_PENDING_COPY } from "../src/ui/strings";

/**
 * One test per condition that decides whether a scan strip button shows. Cases already covered in
 * uiScanStrip.test.ts are not repeated: Stop present while running and absent when done (uiScanStrip
 * "while running..." and "when done..."), Retry scan present on a whole failure, Open Settings present
 * with errorAction settings and a handler, Retry failed present on a partial failure, Retry failed absent
 * with zero failed chunks, and the per-chunk Retry row (uiScanStrip "one row per failed chunk...").
 */

/** One chunk's progress; the defaults put it at its own place in a three-chunk scan. */
function chunk(id: number, state: ScanStripChunk["state"], extra: Partial<ScanStripChunk> = {}): ScanStripChunk {
  return { chunkId: id, state, position: id + 1, total: 3, ...extra };
}

describe("scan strip buttons: when each one shows", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("Stop shows while the scan runs", () => {
    // Arrange: a running scan with one chunk in flight.
    root.append(renderScanStrip({ running: true, chunks: [chunk(0, "running")], onStop: vi.fn(), onRetryChunk: vi.fn() }));
    // Assert
    expect(root.querySelector(".scan-stop")).not.toBeNull();
  });

  it("Retry scan shows on a whole failure with a handler", () => {
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryScan: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-retry-scan")).not.toBeNull();
  });

  it("Retry failed chunks shows on a partial failure of two or more chunks with a handler", () => {
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(0, "done"), chunk(1, "failed", { failedCode: "relay_offline" }), chunk(2, "failed", { failedCode: "relay_timeout" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryFailed: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-retry-failed")).not.toBeNull();
  });

  it("Open Settings shows when the failure names settings and a handler is given", () => {
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        errorText: "No model available.",
        errorAction: "models",
        onOpenSettings: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-open-settings")).not.toBeNull();
  });

  it("the per-chunk Retry button shows on a failed chunk of a partial failure", () => {
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(0, "done"), chunk(1, "failed", { failedCode: "relay_offline" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    expect(root.querySelector("button.scan-retry")).not.toBeNull();
  });

  it("Retry scan is absent when the scan is not failed, even with a handler", () => {
    // Arrange: every chunk done, so the scan is not failed.
    const props = {
      running: false,
      chunks: [chunk(0, "done", { position: 1, total: 2 }), chunk(1, "done", { position: 2, total: 2 })],
      onStop: vi.fn(),
      onRetryChunk: vi.fn(),
      onRetryScan: vi.fn(),
    };
    // Act
    root.append(renderScanStrip(props));
    // Assert
    expect(root.querySelector(".scan-retry-scan")).toBeNull();
  });

  it("Retry scan is absent while the scan runs, even with a failed chunk and a handler", () => {
    root.append(
      renderScanStrip({
        running: true,
        chunks: [chunk(0, "failed", { failedCode: "relay_timeout" }), chunk(1, "running")],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryScan: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-retry-scan")).toBeNull();
  });

  it("Retry scan is absent on a partial failure even when failed is set and a handler is given", () => {
    // Mutation target: dropping the !partial condition in renderScanStrip makes this test red.
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "done"), chunk(1, "failed", { failedCode: "no_engine" }), chunk(2, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryScan: vi.fn(),
        onRetryFailed: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-retry-scan")).toBeNull();
    expect(root.querySelector(".scan-retry-failed")).not.toBeNull();
  });

  it("Retry scan is absent on a whole failure when no handler is given", () => {
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        errorText: "No model available.",
      }),
    );
    expect(root.querySelector(".scan-retry-scan")).toBeNull();
  });

  it("Retry failed chunks is absent when only one chunk failed, even with a handler", () => {
    // Arrange: one failed chunk among a done one; its row Retry is the only retry.
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(0, "done"), chunk(1, "failed", { failedCode: "relay_offline" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryFailed: vi.fn(),
      }),
    );
    // Assert
    expect(root.querySelector(".scan-retry-failed")).toBeNull();
    expect(root.querySelector("button.scan-retry")).not.toBeNull();
  });

  it("Retry failed chunks is absent on a partial failure when no handler is given", () => {
    root.append(
      renderScanStrip({
        running: false,
        chunks: [chunk(0, "done"), chunk(1, "failed", { failedCode: "relay_offline" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-failed-count")?.textContent).toBe("1 part failed");
    expect(root.querySelector(".scan-retry-failed")).toBeNull();
  });

  it("Open Settings is absent when the failure names settings but no handler is given", () => {
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        errorText: "No model available.",
        errorAction: "models",
      }),
    );
    expect(root.querySelector(".scan-error-message")?.textContent).toBe("No model available.");
    expect(root.querySelector(".scan-open-settings")).toBeNull();
  });

  it("Open Settings is absent when the failure names no next step, even with a handler", () => {
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "failed", { failedCode: "no_engine" })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        errorText: "No model available.",
        onOpenSettings: vi.fn(),
      }),
    );
    expect(root.querySelector(".scan-error-message")?.textContent).toBe("No model available.");
    expect(root.querySelector(".scan-open-settings")).toBeNull();
  });

  it("the per-chunk Retry button is absent on a done chunk", () => {
    root.append(renderScanStrip({ running: false, chunks: [chunk(0, "done", { position: 1, total: 1 })], onStop: vi.fn(), onRetryChunk: vi.fn() }));
    expect(root.querySelector("button.scan-retry")).toBeNull();
    expect(root.querySelector(".scan-failed")).toBeNull();
  });

  it("a lone fatal failed part keeps its row and Retry in a partial scan", () => {
    // Arrange: one part done, one failed with the fatal reason; the row is the only retry control.
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "done", { position: 1, total: 2 }), chunk(1, "failed", { failedCode: "no_credit", position: 2, total: 2 })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        fatalCode: "no_credit",
      }),
    );
    // Assert
    expect(root.querySelectorAll(".scan-failed-chunk")).toHaveLength(1);
    expect(root.querySelector("button.scan-retry")).not.toBeNull();
  });

  it("with two failed parts, the fatal ones get no row (retry-all behaviour unchanged)", () => {
    root.append(
      renderScanStrip({
        running: false,
        failed: true,
        chunks: [chunk(0, "done", { position: 1, total: 3 }), chunk(1, "failed", { failedCode: "no_credit", position: 2, total: 3 }), chunk(2, "failed", { failedCode: "no_credit", position: 3, total: 3 })],
        onStop: vi.fn(),
        onRetryChunk: vi.fn(),
        onRetryFailed: vi.fn(),
        fatalCode: "no_credit",
      }),
    );
    expect(root.querySelector(".scan-failed-chunk")).toBeNull();
    expect(root.querySelector(".scan-retry-failed")).not.toBeNull();
  });
});
