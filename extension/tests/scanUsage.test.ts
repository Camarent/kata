import { describe, expect, it, vi } from "vitest";
import {
  addScanUsage,
  loadScanUsage,
  SCAN_USAGE_STORAGE_KEY,
  scanUsageSince,
  type ScanUsage,
} from "../src/scanUsage";
import type { PanelState } from "../src/sidepanelState";
import { scanHandlers } from "../src/sidepanelScan";
import { renderScanTab } from "../src/sidepanelViews";
import type { StorageArea } from "../src/tokenStore";
import type { PanelHandlers } from "../src/types";

/** An in-memory storage area: the usage module only needs get and set. */
function memoryArea(): StorageArea {
  const items = new Map<string, unknown>();
  return {
    get: async (key) => (items.has(key) ? { [key]: items.get(key) } : {}),
    set: async (values) => {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    remove: async (key) => {
      items.delete(key);
    },
  };
}

const ANSWER_USAGE = { input_tokens: 10, output_tokens: 4, model: "m" };

describe("scanUsage", () => {
  it("sums the tokens and counts the calls of two answered calls", async () => {
    const area = memoryArea();
    await addScanUsage(area, ANSWER_USAGE);
    await addScanUsage(area, { input_tokens: 3, output_tokens: 1, model: "m" });
    expect(await loadScanUsage(area)).toEqual({
      calls: 2,
      inputTokens: 13,
      outputTokens: 5,
    });
  });

  it("counts a call without usage as one call with zero tokens", async () => {
    const area = memoryArea();
    await addScanUsage(area, null);
    expect(await loadScanUsage(area)).toEqual({
      calls: 1,
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it("keeps every call when two answers add at the same time", async () => {
    const area = memoryArea();
    await Promise.all([
      addScanUsage(area, ANSWER_USAGE),
      addScanUsage(area, ANSWER_USAGE),
    ]);
    expect((await loadScanUsage(area)).calls).toBe(2);
  });

  it("reads zero totals when nothing is stored", async () => {
    expect(await loadScanUsage(memoryArea())).toEqual({
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
  });

  it("gives the difference of two reads of the totals", () => {
    const start: ScanUsage = { calls: 2, inputTokens: 13, outputTokens: 5 };
    const end: ScanUsage = { calls: 5, inputTokens: 40, outputTokens: 17 };
    expect(scanUsageSince(start, end)).toEqual({
      calls: 3,
      inputTokens: 27,
      outputTokens: 12,
    });
  });
});

/** Handlers the Scan tab may call; this test only reads the rendered text, so no handler runs. */
function tabHandlers(): PanelHandlers {
  return {
    onTab: vi.fn(),
    onSignIn: vi.fn(),
    onDisconnect: vi.fn(),
    onChangeServer: vi.fn(),
    onCancelChange: vi.fn(),
    onKnown: vi.fn(async () => "saved" as const),
    onScan: vi.fn(async () => {}),
    onReview: vi.fn(async () => {}),
    onSetConcept: vi.fn(async () => {}),
    onCloseReview: vi.fn(),
    onOpenCourse: vi.fn(async () => {}),
    onOpenCoursePreview: vi.fn(async () => {}),
    onDeleteCourse: vi.fn(async () => {}),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(),
  };
}

describe("scan usage line on the scan tab", () => {
  it("shows the calls and tokens of the last scan once it has ended", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      scanUsage: { calls: 3, inputTokens: 27, outputTokens: 12 },
    };
    const tab = renderScanTab(state, tabHandlers());
    expect(tab.querySelector(".scan-usage")?.textContent).toBe(
      "3 model calls, 27 input tokens, 12 output tokens",
    );
  });

  it("shows no usage line before a scan has ended", () => {
    const tab = renderScanTab(
      { session: null, status: { kind: "idle" } },
      tabHandlers(),
    );
    expect(tab.querySelector(".scan-usage")).toBeNull();
  });
});

/** A scan result with no chunks: the scan's concepts are not the point of these tests. */
const EMPTY_SCAN_RESULT = {
  ok: true as const,
  data: {
    areaId: 1,
    topicId: 1,
    area: "Area",
    topic: "Topic",
    blocks: [],
    chunks: [],
  },
};

/** A scan result with one done chunk: the scan owes a graph read, as a scan with a stored chunk does. */
const DONE_SCAN_RESULT = {
  ok: true as const,
  data: {
    ...EMPTY_SCAN_RESULT.data,
    chunks: [{ chunkId: 0, state: "done" as const }],
  },
};

/** A promise the test resolves by hand, to hold one step of a scan open. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** A graph client for scans whose page read is refused: no graph job is queued, so no method runs. */
function graphClient() {
  return {
    scanGraph: vi.fn(),
    jobStatus: vi.fn(),
    graphPage: vi.fn(),
    graphTopics: vi.fn(),
    cancelJob: vi.fn(),
  };
}

describe("scan usage totals around a scan", () => {
  it("shows the calls and tokens answered during this scan, not the totals before it", async () => {
    // Arrange: two calls before the scan; one call is answered while the scan runs.
    const state: PanelState = { session: null, status: { kind: "idle" } };
    const area = memoryArea();
    await addScanUsage(area, ANSWER_USAGE);
    await addScanUsage(area, { input_tokens: 3, output_tokens: 1, model: "m" });
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => {
            await addScanUsage(area, ANSWER_USAGE);
            return EMPTY_SCAN_RESULT;
          },
        },
      },
      area,
      state,
      draw: () => {},
    });
    // Act
    await scan.onScan();
    // Assert
    expect(state.scanUsage).toEqual({
      calls: 1,
      inputTokens: 10,
      outputTokens: 4,
    });
  });

  it("keeps the usage line when the stored graph is loaded while the scan runs", async () => {
    // Arrange: the tab reloads the stored graph during the scan, and one call is answered.
    const state: PanelState = { session: null, status: { kind: "idle" } };
    const area = memoryArea();
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message: unknown) => {
            if ((message as { type: string }).type !== "panel:scanConcepts")
              return { ok: false as const, error: "no page" };
            await scan.loadStoredGraph();
            await addScanUsage(area, ANSWER_USAGE);
            return EMPTY_SCAN_RESULT;
          },
        },
      },
      area,
      state,
      draw: () => {},
      graph: { client: graphClient },
    });
    // Act
    await scan.onScan();
    // Assert
    expect(state.scanUsage).toEqual({
      calls: 1,
      inputTokens: 10,
      outputTokens: 4,
    });
  });

  it("ends the scan with no usage line when the totals cannot be read", async () => {
    // Arrange: every storage read rejects.
    const state: PanelState = { session: null, status: { kind: "idle" } };
    const base = memoryArea();
    const area: StorageArea = {
      ...base,
      get: async () => {
        throw new Error("storage read failed");
      },
    };
    const scan = scanHandlers({
      api: { runtime: { sendMessage: async () => EMPTY_SCAN_RESULT } },
      area,
      state,
      draw: () => {},
    });
    // Act
    await scan.onScan();
    // Assert: the scan ended, so a later scan can start; no line is shown.
    expect(state.status.kind).not.toBe("scanning");
    expect(state.scanUsage).toBeUndefined();
  });

  it("clears the usage line of the last scan as soon as a new scan starts", async () => {
    // Arrange: the first scan ends with a usage line.
    const state: PanelState = { session: null, status: { kind: "idle" } };
    const area = memoryArea();
    const scan = scanHandlers({
      api: { runtime: { sendMessage: async () => EMPTY_SCAN_RESULT } },
      area,
      state,
      draw: () => {},
    });
    await scan.onScan();
    state.scanUsage = { calls: 9, inputTokens: 9, outputTokens: 9 };
    // Act: the second scan starts; its first step runs before any await.
    const second = scan.onScan();
    // Assert
    expect(state.scanUsage).toBeUndefined();
    await second;
  });

  it.each([
    ["is already running", false],
    ["is still reading its start totals", true],
  ])(
    "shows no line when a scan ends while a newer scan %s",
    async (_name, holdNewerStart) => {
      // Arrange: scan A has its reply and waits in its graph load on the page read.
      const state: PanelState = { session: null, status: { kind: "idle" } };
      const stored = memoryArea();
      const pageRead = gate();
      const newerReply = gate();
      const newerStart = gate();
      let startRead: Promise<void> = Promise.resolve();
      const area: StorageArea = {
        ...stored,
        get: async (key) => {
          await startRead;
          return stored.get(key);
        },
      };
      let scans = 0;
      const scan = scanHandlers({
        api: {
          runtime: {
            sendMessage: async (message) => {
              if (message.type === "panel:scanPage") {
                await pageRead.opened;
                return { ok: false as const, error: "no page" };
              }
              scans += 1;
              if (scans > 1) await newerReply.opened;
              return DONE_SCAN_RESULT;
            },
          },
        },
        area,
        state,
        draw: () => {},
        graph: { client: graphClient },
      });
      const first = scan.onScan();
      await vi.waitFor(() => expect(state.graphLoading).toBe(true));
      // Act: scan B starts, then A's graph load ends. A held start read also holds A's end read.
      if (holdNewerStart) startRead = newerStart.opened;
      const second = scan.onScan();
      if (!holdNewerStart) await vi.waitFor(() => expect(scans).toBe(2));
      pageRead.open();
      await new Promise((resolve) => setTimeout(resolve, 0));
      newerStart.open();
      await first;
      // Assert
      expect(state.scanUsage).toBeUndefined();
      newerReply.open();
      await second;
      expect(state.scanUsage).toEqual({
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
      });
    },
  );

  it("shows no line when a newer scan starts while the ended scan reads its totals", async () => {
    // Arrange: scan A's end read of the totals is held open.
    const state: PanelState = { session: null, status: { kind: "idle" } };
    const stored = memoryArea();
    const endRead = gate();
    const newerReply = gate();
    let reads = 0;
    const area: StorageArea = {
      ...stored,
      get: async (key) => {
        if (key === SCAN_USAGE_STORAGE_KEY && ++reads === 2)
          await endRead.opened;
        return stored.get(key);
      },
    };
    let scans = 0;
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => {
            scans += 1;
            if (scans > 1) await newerReply.opened;
            return EMPTY_SCAN_RESULT;
          },
        },
      },
      area,
      state,
      draw: () => {},
    });
    const first = scan.onScan();
    await vi.waitFor(() => expect(reads).toBe(2));
    // Act: scan B starts, then A's end read returns.
    const second = scan.onScan();
    endRead.open();
    await first;
    // Assert
    expect(state.scanUsage).toBeUndefined();
    newerReply.open();
    await second;
  });

  it("shows no line when a scan ends during a newer scan's start, after its graph load began", async () => {
    // Arrange: scan A adds one answered call, then its graph load waits on the page read.
    const state: PanelState = { session: null, status: { kind: "idle" } };
    const area = memoryArea();
    const pageRead = gate();
    const graphHeld = gate();
    let pageReads = 0;
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message) => {
            if (message.type === "panel:scanPage") {
              pageReads += 1;
              if (pageReads === 1) {
                await addScanUsage(area, ANSWER_USAGE);
                graphHeld.open();
                await pageRead.opened;
              }
              return { ok: false as const, error: "no page" };
            }
            return DONE_SCAN_RESULT;
          },
        },
      },
      area,
      state,
      draw: () => {},
      graph: { client: graphClient },
    });
    const first = scan.onScan();
    await graphHeld.opened;
    // Act: scan B runs to its end while A's graph load is still held; then A's graph load ends.
    await scan.onScan();
    expect(state.scanUsage).toEqual({
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
    pageRead.open();
    await first;
    // Assert: A's end must not overwrite the line of B.
    expect(state.scanUsage).toEqual({
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
    });
  });
});
