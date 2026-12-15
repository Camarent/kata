import { describe, expect, it } from "vitest";
import type { PanelState } from "../src/sidepanelState";
import type { ConceptScanResult, ScanChunkState } from "../src/conceptScan";
import { startsScan } from "../src/messages";
import { applyScanProgress, scanHandlers } from "../src/sidepanelScan";

const session = { baseUrl: "http://localhost:8000", token: "t" };

/** A scan result of one chunk; the chunk states are the authoritative end of the strip. */
function resultWith(chunkState: "done" | "failed"): ConceptScanResult {
  return {
    areaId: 1,
    topicId: 1,
    area: "Area",
    topic: "Topic",
    blocks: [],
    chunks: [{ chunkId: 0, state: chunkState }],
  };
}

describe("scan end outcome", () => {
  it("a scan with one failed chunk ends failed even when the reply is an idle result", async () => {
    const state: PanelState = { session, rows: [], status: { kind: "idle" } };
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => {
            applyScanProgress(state, {
              type: "scan:progress",
              chunkId: 0,
              state: "failed",
              index: 0,
              total: 1,
              failedCode: "relay_timeout",
            });
            expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
            return { ok: true as const, data: resultWith("failed") };
          },
        },
      },
      state,
      draw: () => {},
    });
    await scan.onScan();
    expect(state.status).toEqual({ kind: "idle" });
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("a clean scan ends done", async () => {
    const state: PanelState = { session, rows: [], status: { kind: "idle" } };
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => ({ ok: true as const, data: resultWith("done") }),
        },
      },
      state,
      draw: () => {},
    });
    await scan.onScan();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });

  it("a scan that the backend refuses ends failed", async () => {
    const state: PanelState = { session, rows: [], status: { kind: "idle" } };
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => ({ ok: false as const, error: "refused", code: "timeout" }),
        },
      },
      state,
      draw: () => {},
    });
    await scan.onScan();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });
});

describe("startsScan with total 0", () => {
  it("a waiting event with total 0 over a non-empty known list starts a new scan (current result: true)", () => {
    const known = new Map<number, ScanChunkState>([[0, "done"]]);
    expect(startsScan({ chunkId: 5, state: "waiting" }, known, 0)).toBe(true);
  });
});
