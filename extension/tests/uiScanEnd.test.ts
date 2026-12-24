import { describe, expect, it, vi, type Mock } from "vitest";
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
    badLines: 0,
  };
}

describe("scan end outcome", () => {
  it("a scan with one failed chunk ends failed even when the reply is an idle result", async () => {
    const state: PanelState = { session, status: { kind: "idle" } };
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
            // The jobs line waits for the scan's end: no outcome before the reply is applied and the graph read ran.
            expect(state.lastJob).toBeFalsy();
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
    const state: PanelState = { session, status: { kind: "idle" } };
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => ({
            ok: true as const,
            data: resultWith("done"),
          }),
        },
      },
      state,
      draw: () => {},
    });
    await scan.onScan();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });

  it("a scan that the backend refuses ends failed", async () => {
    const state: PanelState = { session, status: { kind: "idle" } };
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => ({
            ok: false as const,
            error: "refused",
            code: "timeout",
          }),
        },
      },
      state,
      draw: () => {},
    });
    await scan.onScan();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });
});

/** A graph client whose calls the tests count; the calls answer nothing, so a graph read that reaches one waits. */
function graphSpy(): {
  scanGraph: Mock;
  jobStatus: Mock;
  graphPage: Mock;
  graphTopics: Mock;
  cancelJob: Mock;
} {
  return {
    scanGraph: vi.fn(),
    jobStatus: vi.fn(),
    graphPage: vi.fn(),
    graphTopics: vi.fn(),
    cancelJob: vi.fn(),
  };
}

/** The reply of panel:scanPage for a page that can be read. */
const PAGE_REPLY = {
  ok: true as const,
  data: { pageKey: "page-1", url: "https://example.test/a", title: "A", text: "text" },
};

const STORED_GRAPH = { nodes: [] };

/** A graph client whose job ends with `status` and whose page read answers STORED_GRAPH. */
function graphEnding(status: "done" | "failed"): ReturnType<typeof graphSpy> {
  return {
    scanGraph: vi.fn().mockResolvedValue(42),
    jobStatus: vi.fn().mockResolvedValue({ status, known: null, topic: null }),
    graphPage: vi.fn().mockResolvedValue(STORED_GRAPH),
    graphTopics: vi.fn().mockResolvedValue([]),
    cancelJob: vi.fn(),
  };
}

describe("a panel scan ends after its graph read", () => {
  it("no graph job is queued after Stop, although a chunk ended done", async () => {
    // Arrange: a chunk ends done, then the scan reply waits.
    const state: PanelState = { session, status: { kind: "idle" } };
    const sent: string[] = [];
    let answerScan: () => void = () => undefined;
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            sent.push(message.type);
            if (message.type !== "panel:scanConcepts") return { ok: true as const, data: {} };
            applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "done", index: 0, total: 2 });
            await new Promise<void>((resolve) => {
              answerScan = resolve;
            });
            return { ok: true as const, cancelled: true, data: { error: "scan cancelled" } };
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => graphSpy() },
    });
    // Act: Stop while the reply waits, then the cancelled reply lands.
    const running = scan.onScan();
    await vi.waitFor(() => expect(state.scan?.chunks).toHaveLength(1));
    scan.onScanStop();
    answerScan();
    await running;
    // Assert: no page was read for a graph job.
    expect(sent).not.toContain("panel:scanPage");
    expect(state.scan?.running).toBe(false);
  });

  it.each([
    { end: "a refused page read", page: { ok: false as const, error: "no page" }, client: () => graphSpy(), outcome: "failed" },
    {
      end: "a refused scan.graph job",
      page: PAGE_REPLY,
      client: () => ({ ...graphSpy(), scanGraph: vi.fn().mockRejectedValue(new Error("refused")) }),
      outcome: "failed",
    },
    { end: "a failed scan.graph job", page: PAGE_REPLY, client: () => graphEnding("failed"), outcome: "failed" },
    { end: "a signed-out client", page: PAGE_REPLY, client: () => null, outcome: "done" },
  ])("$end ends the strip", async ({ page, client, outcome }) => {
    const state: PanelState = { session, status: { kind: "idle" } };
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            if (message.type === "panel:scanPage") return page;
            applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "done", index: 0, total: 1 });
            return { ok: true as const, data: resultWith("done") };
          },
        },
      },
      state,
      draw: () => {},
      graph: { client, pollMs: 0 },
    });
    await scan.onScan();
    expect(state.scan?.running).toBe(false);
    expect(state.lastJob).toEqual({ kind: "scan", outcome });
  });

  it("the strip runs and the jobs line stays empty until the graph read ends, even when the last chunk event came first", async () => {
    // Arrange: the last chunk event lands before the reply; the page read waits.
    const state: PanelState = { session, status: { kind: "idle" } };
    let finishRead: () => void = () => undefined;
    const readHeld = new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            if (message.type === "panel:scanPage") {
              await readHeld;
              return { ok: false as const, error: "no page" };
            }
            applyScanProgress(state, {
              type: "scan:progress",
              chunkId: 0,
              state: "done",
              index: 0,
              total: 1,
            });
            return { ok: true as const, data: resultWith("done") };
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => graphSpy() },
    });
    // Act: the scan runs while its graph read waits.
    const running = scan.onScan();
    await vi.waitFor(() => expect(state.graphLoading).toBe(true));
    // Assert: the strip still runs and the jobs line shows no outcome.
    expect(state.scan?.running).toBe(true);
    expect(state.lastJob).toBeFalsy();
    // Act: the read ends.
    finishRead();
    await running;
    // Assert: the scan ends, and a graph page read the background refused reads failed.
    expect(state.scan?.running).toBe(false);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("no graph job is queued after a scan error", async () => {
    const state: PanelState = { session, status: { kind: "idle" } };
    const sent: string[] = [];
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            sent.push(message.type);
            return { ok: false as const, error: "refused" };
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => graphSpy() },
    });
    await scan.onScan();
    expect(sent).toEqual(["panel:scanConcepts"]);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("no graph job is queued when no chunk ended done", async () => {
    const state: PanelState = { session, status: { kind: "idle" } };
    const sent: string[] = [];
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            sent.push(message.type);
            return { ok: true as const, data: resultWith("failed") };
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => graphSpy() },
    });
    await scan.onScan();
    expect(sent).toEqual(["panel:scanConcepts"]);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("with one done and one failed chunk the graph job still runs and the scan ends failed", async () => {
    const state: PanelState = { session, status: { kind: "idle" } };
    const sent: string[] = [];
    const mixed: ConceptScanResult = {
      ...resultWith("failed"),
      chunks: [
        { chunkId: 0, state: "done" },
        { chunkId: 1, state: "failed" },
      ],
    };
    const graph = graphEnding("done");
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            sent.push(message.type);
            return message.type === "panel:scanConcepts" ? { ok: true as const, data: mixed } : PAGE_REPLY;
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => graph, pollMs: 0 },
    });
    await scan.onScan();
    expect(sent).toEqual(["panel:scanConcepts", "panel:scanPage"]);
    expect(graph.scanGraph).toHaveBeenCalledWith({ ...PAGE_REPLY.data, partIndex: 0, partTotal: 1 });
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("a scan the card started closes its strip at the last chunk, with no graph job", () => {
    const state: PanelState = { session, status: { kind: "idle" } };
    applyScanProgress(state, {
      type: "scan:progress",
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 1,
    });
    expect(state.scan?.running).toBe(true);
    applyScanProgress(state, {
      type: "scan:progress",
      chunkId: 0,
      state: "done",
      index: 0,
      total: 1,
    });
    expect(state.scan?.running).toBe(false);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });

  it("the first done retry of a scan with no done chunk queues its graph read, a later retry queues none", async () => {
    // Arrange: the panel's scan ended with its only chunk failed, so it queued no graph read.
    const state: PanelState = {
      session,
      status: { kind: "idle" },
      scan: {
        running: false,
        chunks: [{ chunkId: 0, state: "failed", total: 1 }],
        panelOwned: true,
      },
    };
    const sent: string[] = [];
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            sent.push(message.type);
            if (message.type === "panel:scanRetryChunk")
              return { ok: true as const, data: { chunkId: 0, state: "done" } };
            return PAGE_REPLY;
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => graphEnding("done"), pollMs: 0 },
    });
    // Act: the first retry makes the chunk done.
    await scan.onScanRetryChunk(0);
    // Assert: the graph read ran once and its results are shown.
    expect(state.graph).toEqual(STORED_GRAPH);
    expect(sent.filter((type) => type === "panel:scanPage")).toHaveLength(1);
    // Act: a second retry.
    await scan.onScanRetryChunk(0);
    // Assert: no further graph read.
    expect(sent.filter((type) => type === "panel:scanPage")).toHaveLength(1);
  });

  it("a failed graph read keeps its failure through a later chunk retry", async () => {
    // Arrange: one chunk done, one failed; the graph job is refused, so the graph read fails.
    const state: PanelState = { session, status: { kind: "idle" } };
    const mixed: ConceptScanResult = {
      ...resultWith("failed"),
      chunks: [
        { chunkId: 0, state: "done" },
        { chunkId: 1, state: "failed" },
      ],
    };
    const graph = {
      ...graphSpy(),
      scanGraph: vi.fn().mockRejectedValue(new Error("refused")),
    };
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            if (message.type === "panel:scanConcepts")
              return { ok: true as const, data: mixed };
            if (message.type === "panel:scanPage")
              return {
                ok: true as const,
                data: {
                  pageKey: "page-1",
                  url: "https://example.test/a",
                  title: "A",
                  text: "text",
                },
              };
            return { ok: true as const, data: { chunkId: 1, state: "done" } };
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => graph },
    });
    // Act: the scan ends with its graph read failed.
    await scan.onScan();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
    // Act: the failed chunk retries and ends done.
    await scan.onScanRetryChunk(1);
    // Assert: the graph failure stays on the jobs line.
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("a card-started scan queues no graph read on a chunk retry", async () => {
    // Arrange: the card scan ended with its only chunk failed; the panel did not start it.
    const state: PanelState = {
      session,
      status: { kind: "idle" },
      scan: {
        running: false,
        chunks: [{ chunkId: 0, state: "failed", total: 1 }],
      },
    };
    const sent: string[] = [];
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            sent.push(message.type);
            if (message.type === "panel:scanRetryChunk")
              return { ok: true as const, data: { chunkId: 0, state: "done" } };
            return { ok: false as const, error: "no page" };
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => graphSpy() },
    });
    // Act: the retry makes the chunk done.
    await scan.onScanRetryChunk(0);
    // Assert: no graph read ran, so the card scan owes no graph job.
    expect(sent).toEqual(["panel:scanRetryChunk"]);
  });
});

describe("startsScan with total 0", () => {
  it("a waiting event with total 0 over a non-empty known list starts a new scan (current result: true)", () => {
    const known = new Map<number, ScanChunkState>([[0, "done"]]);
    expect(startsScan({ chunkId: 5, state: "waiting" }, known, 0)).toBe(true);
  });
});
