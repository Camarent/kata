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

/** A rows client whose page read and topic tree answer the stored rows. */
function rowsClient(): {
  graphPage: Mock;
  graphTopics: Mock;
  listConceptMarks: Mock;
  getPageMarks: Mock;
} {
  return {
    graphPage: vi.fn().mockResolvedValue(STORED_GRAPH),
    graphTopics: vi.fn().mockResolvedValue([]),
    listConceptMarks: vi.fn().mockResolvedValue([]),
    getPageMarks: vi.fn().mockResolvedValue(null),
  };
}

/** The reply of panel:scanPage for a page that can be read. */
const PAGE_REPLY = {
  ok: true as const,
  data: { pageKey: "page-1", url: "https://example.test/a", title: "A", text: "text" },
};

const STORED_GRAPH = { nodes: [] };

describe("a panel scan ends after its rows load", () => {
  it("Stop loads what is stored and records no jobs line", async () => {
    // Arrange: a chunk ends done, then the scan reply waits.
    const state: PanelState = { session, status: { kind: "idle" } };
    const client = rowsClient();
    let answerScan: () => void = () => undefined;
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            if (message.type === "panel:scanPage") return PAGE_REPLY;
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
      graph: { client: () => client },
    });
    // Act: Stop while the reply waits, then the cancelled reply lands.
    const running = scan.onScan();
    await vi.waitFor(() => expect(state.scan?.chunks).toHaveLength(1));
    scan.onScanStop();
    answerScan();
    await running;
    // Assert: the stored rows loaded, the strip is stopped and no outcome is recorded.
    await vi.waitFor(() => expect(state.graph).toEqual(STORED_GRAPH));
    expect(state.scan?.running).toBe(false);
    expect(state.lastJob).toBeNull();
  });

  it.each([
    { end: "a refused page read", page: { ok: false as const, error: "no page" }, client: () => rowsClient(), outcome: "failed" },
    {
      end: "a failed rows read",
      page: PAGE_REPLY,
      client: () => ({ ...rowsClient(), graphPage: vi.fn().mockRejectedValue(new Error("refused")) }),
      outcome: "failed",
    },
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
      graph: { client },
    });
    await scan.onScan();
    expect(state.scan?.running).toBe(false);
    expect(state.lastJob).toEqual({ kind: "scan", outcome });
  });

  it("the strip runs and the jobs line stays empty until the rows load ends, even when the last chunk event came first", async () => {
    // Arrange: the last chunk event lands before the reply; the page read waits.
    const state: PanelState = { session, status: { kind: "idle" } };
    let finishRead: () => void = () => undefined;
    const readHeld = new Promise<void>((resolve) => {
      finishRead = resolve;
    });
    let reading = false;
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            if (message.type === "panel:scanPage") {
              reading = true;
              await readHeld;
              return { ok: false as const, error: "no page" };
            }
            applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "done", index: 0, total: 1 });
            return { ok: true as const, data: resultWith("done") };
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => rowsClient() },
    });
    // Act: the scan runs while its rows load waits.
    const running = scan.onScan();
    await vi.waitFor(() => expect(reading).toBe(true));
    // Assert: the strip still runs and the jobs line shows no outcome.
    expect(state.scan?.running).toBe(true);
    expect(state.lastJob).toBeFalsy();
    // Act: the read ends.
    finishRead();
    await running;
    // Assert: the scan ends, and a page read the background refused reads failed.
    expect(state.scan?.running).toBe(false);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it.each([
    { end: "a scan error", reply: { ok: false as const, error: "refused" } },
    { end: "a scan whose only chunk failed", reply: { ok: true as const, data: resultWith("failed") } },
  ])("no rows are read after $end", async ({ reply }) => {
    const state: PanelState = { session, status: { kind: "idle" } };
    const sent: string[] = [];
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            sent.push(message.type);
            return reply;
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => rowsClient() },
    });
    await scan.onScan();
    expect(sent).toEqual(["panel:scanConcepts"]);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("with one done and one failed chunk the rows load and the scan ends failed", async () => {
    const state: PanelState = { session, status: { kind: "idle" } };
    const mixed: ConceptScanResult = {
      ...resultWith("failed"),
      chunks: [
        { chunkId: 0, state: "done" },
        { chunkId: 1, state: "failed" },
      ],
    };
    const client = rowsClient();
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) =>
            message.type === "panel:scanConcepts" ? { ok: true as const, data: mixed } : PAGE_REPLY,
        },
      },
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    await scan.onScan();
    expect(client.graphPage).toHaveBeenCalledWith("page-1");
    expect(state.graph).toEqual(STORED_GRAPH);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("a scan the card started closes its strip at the last chunk", () => {
    const state: PanelState = { session, status: { kind: "idle" } };
    const scan = scanHandlers({ api: { runtime: { sendMessage: async () => PAGE_REPLY } }, state, draw: () => {} });
    const send = (chunkState: ScanChunkState): void => {
      const message = { type: "scan:progress" as const, chunkId: 0, state: chunkState, index: 0, total: 1 };
      applyScanProgress(state, message);
      scan.onScanProgress(message);
    };
    send("waiting");
    expect(state.scan?.running).toBe(true);
    send("failed");
    expect(state.scan?.running).toBe(false);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("a card-started scan's chunk retry records no jobs line", async () => {
    // Arrange: the card scan ended with its only chunk failed; the panel did not start it.
    const state: PanelState = {
      session,
      status: { kind: "idle" },
      scan: { running: false, chunks: [{ chunkId: 0, state: "failed", total: 1 }] },
    };
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) =>
            message.type === "panel:scanRetryChunk" ? { ok: true as const, data: { chunkId: 0, state: "done" } } : PAGE_REPLY,
        },
      },
      state,
      draw: () => {},
      graph: { client: () => rowsClient() },
    });
    // Act: the retry makes the chunk done.
    await scan.onScanRetryChunk(0);
    // Assert: the rows loaded and the jobs line stays as it was.
    expect(state.graph).toEqual(STORED_GRAPH);
    expect(state.lastJob).toBeUndefined();
  });
});

describe("startsScan with total 0", () => {
  it("a waiting event with total 0 over a non-empty known list starts a new scan (current result: true)", () => {
    const known = new Map<number, ScanChunkState>([[0, "done"]]);
    expect(startsScan({ chunkId: 5, state: "waiting" }, known, 0)).toBe(true);
  });
});
