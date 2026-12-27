import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failureMessage } from "../src/ui/failureMessages";
import type { PanelState } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelHandlers } from "../src/types";

/**
 * The scan tab says once why a scan stopped: a fatal reason (scanFatal) or, with no fatal reason, the first
 * failed part's reason. The strip owns that banner; a part that failed with the fatal reason has no row.
 */

const FATAL_CODES = ["no_credit", "key_rejected", "model_not_found", "permission_missing", "no_cloud_key", "no_engine"] as const;

type Chunk = { chunkId: number; state: "done" | "failed"; position: number; total: number; failedCode?: string };

function failedChunk(chunkId: number, failedCode: string): Chunk {
  return { chunkId, state: "failed", position: chunkId + 1, total: 3, failedCode };
}

function doneChunk(chunkId: number): Chunk {
  return { chunkId, state: "done", position: chunkId + 1, total: 3 };
}

/** A scan that ended with the given chunks; the status is idle, so only the scan state carries the failure. */
function endedScan(chunks: Chunk[], scanFatal?: { code: string; detail: [] }): PanelState {
  return {
    session: null,
    status: { kind: "idle" },
    scan: { running: false, chunks },
    ...(scanFatal === undefined ? {} : { scanFatal }),
  } as unknown as PanelState;
}

function handlersWith(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
  return { onScan: vi.fn(), onScanRetryChunk: vi.fn(), ...overrides } as unknown as PanelHandlers;
}

describe("scan tab: one banner for a stopped scan", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  describe("a fatal reason", () => {
    it.each(FATAL_CODES)("shows the %s message exactly once in the strip", (code) => {
      // Arrange: the scan stopped on the fatal reason; its one part failed with another, non-fatal reason.
      const state = endedScan([failedChunk(0, "relay_timeout")], { code, detail: [] });
      // Act
      root.append(renderScanTab(state, handlersWith()));
      // Assert
      const messages = root.querySelectorAll(".scan-error-message");
      expect(messages).toHaveLength(1);
      expect(messages[0]?.textContent).toBe(failureMessage(code).message);
    });

    it.each(FATAL_CODES)("opens the Settings page named by the %s reason's action", (code) => {
      // Arrange
      const action = failureMessage(code).action;
      const onOpenSettingsPage = vi.fn();
      const state = endedScan([failedChunk(0, code)], { code, detail: [] });
      root.append(renderScanTab(state, handlersWith({ onOpenSettingsPage })));
      const openSettings = root.querySelector<HTMLButtonElement>("button.scan-open-settings");
      // Act and assert: the button is there only for a reason with an action.
      if (action === undefined) {
        expect(openSettings).toBeNull();
        return;
      }
      expect(openSettings).not.toBeNull();
      openSettings?.click();
      expect(onOpenSettingsPage).toHaveBeenCalledWith(action);
    });
  });

  it("gives a part that failed with the fatal reason no row, but keeps the count and the retry-failed button", () => {
    // Arrange: two parts failed with no_credit, one with another reason, one part done.
    const state = endedScan(
      [failedChunk(0, "no_credit"), failedChunk(1, "no_credit"), failedChunk(2, "relay_timeout"), doneChunk(3)],
      { code: "no_credit", detail: [] },
    );
    root.append(renderScanTab(state, handlersWith()));
    // Assert: only the other-reason part has a row.
    const rows = root.querySelectorAll("ul.scan-failed li.scan-failed-chunk");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.querySelector(".scan-failed-reason")?.textContent).toBe(failureMessage("relay_timeout").message);
    // Assert: the count line and the retry-failed button stay.
    expect(root.querySelector(".scan-failed-count")?.textContent).toContain("3");
    expect(root.querySelector("button.scan-retry-failed")).not.toBeNull();
  });

  it("shows the first failed part's message when no part is done and no fatal reason stopped the scan", () => {
    // Arrange: every part failed with relay_timeout; nothing fatal.
    const state = endedScan([failedChunk(0, "relay_timeout"), failedChunk(1, "relay_timeout")]);
    root.append(renderScanTab(state, handlersWith()));
    // Assert: the banner names the reason, not only that the scan failed.
    const messages = root.querySelectorAll(".scan-error-message");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.textContent).toBe(failureMessage("relay_timeout").message);
  });
});
