import { describe, expect, it, vi } from "vitest";
import type { ConceptScanResult, ScanChunkStatus } from "../src/conceptScan";
import type { GraphPageOut, GraphTopicOut } from "../src/coreClient";
import type { ScanProgressMessage } from "../src/messages";
import { applyScanProgress, scanHandlers } from "../src/sidepanelScan";
import type { PanelState } from "../src/sidepanelState";

/**
 * A fatal reason (a code the repeat call fails with again) is the scan's failure: the panel state holds it until a
 * retry clears it.
 */

const session = { baseUrl: "http://localhost:8000", token: "t" };

const PAGE = {
  pageKey: "https://ex.test/p",
  url: "https://ex.test/p",
  title: "Example",
  text: "Body text",
};

const GRAPH_PAGE: GraphPageOut = {
  page_key: PAGE.pageKey,
  concepts: [],
  contexts: [],
  mentions: [],
  points: [],
};

function resultWith(chunks: ScanChunkStatus[]): ConceptScanResult {
  return { areaId: 1, topicId: 2, area: "Area", topic: "Topic", blocks: [], chunks, badLines: 0 };
}

const FATAL_CHUNK: ScanChunkStatus = { chunkId: 0, state: "failed", code: "no_credit", detail: [] };

/** A rows client whose calls the tests count. */
function rowsClient() {
  return {
    graphPage: vi.fn(async (_pageKey: string) => GRAPH_PAGE),
    graphTopics: vi.fn(async () => [] as GraphTopicOut[]),
    listConceptMarks: vi.fn(async () => []),
    getPageMarks: vi.fn(async () => null),
  };
}

/** A panel api: scanConcepts answers `scanData()`, scanPage the page, scanRetryChunk `retryData`. */
function apiWith(scanData: () => unknown, retryData?: unknown) {
  return {
    runtime: {
      sendMessage: async (message: { type: string }): Promise<{ ok: true; data?: unknown }> => {
        if (message.type === "panel:scanConcepts") return { ok: true, data: scanData() };
        if (message.type === "panel:scanPage") return { ok: true, data: PAGE };
        if (message.type === "panel:scanRetryChunk") return { ok: true, data: retryData };
        return { ok: true };
      },
    },
  };
}

/** Scan handlers over the api and a rows client, on a fresh idle state. */
function makeScan(api: ReturnType<typeof apiWith>) {
  const state: PanelState = { session, status: { kind: "idle" } };
  const client = rowsClient();
  const scan = scanHandlers({ api, state, draw: () => {}, graph: { client: () => client } });
  return { state, scan, client };
}

describe("a fatal chunk reason sets the scan's fatal failure", () => {
  it("a scan result whose chunk failed with a fatal code keeps that code as scanFatal", async () => {
    // Arrange: a panel scan whose result has one chunk failed with no_credit.
    const { state, scan } = makeScan(apiWith(() => resultWith([FATAL_CHUNK])));
    // Act: the panel runs the scan.
    await scan.onScan();
    // Assert: the fatal failure is held with its code.
    expect(state.scanFatal?.code).toBe("no_credit");
  });

  it("a progress event of a card-started scan with a fatal failed chunk sets scanFatal", () => {
    // Arrange: a scan the card started, with no chunk event yet.
    const state: PanelState = {
      session,
      status: { kind: "scanning" },
      scan: { running: true, panelOwned: true, chunks: [] },
    };
    const message: ScanProgressMessage = {
      type: "scan:progress",
      chunkId: 0,
      state: "failed",
      index: 1,
      total: 1,
      failedCode: "key_rejected",
    };
    // Act: the failed chunk event arrives.
    applyScanProgress(state, message);
    // Assert: the fatal failure is held.
    expect(state.scanFatal?.code).toBe("key_rejected");
  });
});

describe("a scan with a done part and a fatal part", () => {
  it("loads the stored rows and reads failed with the fatal failure", async () => {
    // Arrange: one chunk done, one failed with no_credit.
    const { state, scan, client } = makeScan(
      apiWith(() => resultWith([{ chunkId: 0, state: "done" }, { ...FATAL_CHUNK, chunkId: 1 }])),
    );
    // Act.
    await scan.onScan();
    // Assert: the done part's rows show, and the fatal failure is not read as stopped.
    expect(client.graphPage).toHaveBeenCalledTimes(1);
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.scanFatal?.code).toBe("no_credit");
    expect(state.scan?.stopped).not.toBe(true);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });
});

describe("a retry clears the fatal failure", () => {
  it("a new scan starts without the earlier fatal failure and reads its rows", async () => {
    // Arrange: a first scan that ended with a fatal chunk.
    let scanData: unknown = resultWith([FATAL_CHUNK]);
    const { state, scan, client } = makeScan(apiWith(() => scanData));
    await scan.onScan();
    expect(state.scanFatal?.code).toBe("no_credit");
    // Act: a second scan finds a done chunk only.
    scanData = resultWith([{ chunkId: 0, state: "done" }]);
    await scan.onScan();
    // Assert: the fatal failure is gone and the second scan's rows loaded once.
    expect(state.scanFatal).toBeUndefined();
    expect(client.graphPage).toHaveBeenCalledTimes(1);
  });

  it("a chunk retry that ends done clears the fatal failure and loads the rows", async () => {
    // Arrange: a chunk failed with no_credit, so no rows loaded.
    const { state, scan, client } = makeScan(
      apiWith(() => resultWith([FATAL_CHUNK]), { chunkId: 0, state: "done", index: 1, total: 1 }),
    );
    await scan.onScan();
    expect(client.graphPage).not.toHaveBeenCalled();
    // Act: the chunk is retried and comes back done.
    await scan.onScanRetryChunk(0);
    // Assert: the fatal failure is cleared and the rows loaded once.
    expect(state.scanFatal).toBeUndefined();
    expect(client.graphPage).toHaveBeenCalledTimes(1);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });

  it("a chunk retry keeps the fatal failure while another chunk stays failed with a fatal code", async () => {
    // Arrange: two chunks failed with no_credit.
    const { state, scan } = makeScan(
      apiWith(() => resultWith([FATAL_CHUNK, { ...FATAL_CHUNK, chunkId: 1 }]), { chunkId: 0, state: "done" }),
    );
    await scan.onScan();
    // Act: one of them is retried and comes back done.
    await scan.onScanRetryChunk(0);
    // Assert.
    expect(state.scanFatal?.code).toBe("no_credit");
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });
});
