import { describe, expect, it, vi } from "vitest";
import type { ConceptScanResult } from "../src/conceptScan";
import type { CoreClient, GraphPageOut, GraphTopicOut } from "../src/coreClient";
import type { PanelHandlers } from "../src/types";
import type { PanelState } from "../src/sidepanelState";
import { loadFirstRun } from "../src/firstRun";
import type { StorageArea } from "../src/tokenStore";
import { applyScanProgress, scanHandlers } from "../src/sidepanelScan";
import { renderScanTab } from "../src/sidepanelViews";
import { renderJobsLine } from "../src/ui/panel/jobsLine";
import { clearPanelSession } from "../src/sidepanelHandlers";
import { refusalText } from "../src/ui/failureMessages";
import { SCAN_STATUS_COPY } from "../src/ui/strings";

const session = { baseUrl: "http://localhost:8000" };

/** The active page's fields, as the background's panel:scanPage reply carries them. */
const PAGE = {
  pageKey: "https://ex.test/p",
  url: "https://ex.test/p#top",
  title: "Example",
  text: "Body text",
};

/** A finished scan result with one tagged block. */
function scanResult(): ConceptScanResult {
  return {
    areaId: 1,
    topicId: 2,
    area: "Area",
    topic: "Topic",
    blocks: [
      {
        blockId: "b1",
        concepts: [
          {
            word: "w",
            conceptId: 7,
            label: "Topic",
            definition: "",
            state: "new",
            candidates: [],
          },
        ],
      },
    ],
    chunks: [{ chunkId: 0, state: "done" }],
    badLines: 0,
  };
}

/** The graph view of the page: one concept ref. */
const GRAPH_PAGE: GraphPageOut = {
  page_key: PAGE.pageKey,
  concepts: [{ id: 7, name: "Pregel", trust: "high" }],
  contexts: [],
  mentions: [],
  points: [],
};

/** The knowledge graph's topic tree: the page's concept 7 under a topic, and an unrelated concept 99 under another. */
const GRAPH_TOPICS: GraphTopicOut[] = [
  {
    id: 1,
    name: "Systems",
    concepts: [{ id: 7, name: "Pregel", trust: "high" }],
    children: [],
  },
  {
    id: 2,
    name: "Unrelated",
    concepts: [{ id: 99, name: "Elsewhere", trust: "high" }],
    children: [],
  },
];

type RowsClient = Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">;

/** A fake rows client: the page read and the topic tree answer the constants above. */
function rowsClient() {
  return {
    graphPage: vi.fn(async (_pageKey: string) => GRAPH_PAGE),
    graphTopics: vi.fn(async () => GRAPH_TOPICS),
    listConceptMarks: vi.fn(async () => []),
    getPageMarks: vi.fn(async () => null),
  };
}

/** A panel api whose scanConcepts answers a finished result and scanPage answers the page fields. */
function apiWith(): {
  runtime: {
    sendMessage: (message: { type: string }) => Promise<{ ok: true; data?: unknown }>;
  };
} {
  return {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "panel:scanConcepts") return { ok: true as const, data: scanResult() };
        if (message.type === "panel:scanPage") return { ok: true as const, data: PAGE };
        return { ok: true as const };
      },
    },
  };
}

function stateWith(): PanelState {
  return { session, status: { kind: "idle" } };
}

const handlers = { onScan: vi.fn() } as unknown as PanelHandlers;

/** Panel handlers over `api` and the rows client, on a fresh state. */
function makeScan(client: RowsClient, api: Parameters<typeof scanHandlers>[0]["api"] = apiWith()) {
  const state = stateWith();
  const scan = scanHandlers({ api, state, draw: () => {}, graph: { client: () => client } });
  return { state, scan };
}

/** The state word the strip shows. */
function stripState(state: PanelState): string | null | undefined {
  return renderScanTab(state, handlers).querySelector(".scan-strip-state")?.textContent;
}

/** One macrotask: lets a queued scan reply and row load reach their pending request. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** In-memory local storage: a real StorageArea with no browser behind it. */
function memoryArea(): StorageArea & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return {
    values,
    async get(key: string): Promise<Record<string, unknown>> {
      return values.has(key) ? { [key]: values.get(key) } : {};
    },
    async set(items: Record<string, unknown>): Promise<void> {
      for (const [key, value] of Object.entries(items)) values.set(key, value);
    },
    async remove(key: string): Promise<void> {
      values.delete(key);
    },
  };
}

/** A panel api whose scanConcepts answers `data` and scanPage answers the page fields. */
function apiAnswering(data: unknown): ReturnType<typeof apiWith> {
  return {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "panel:scanConcepts") return { ok: true as const, data };
        if (message.type === "panel:scanPage") return { ok: true as const, data: PAGE };
        return { ok: true as const };
      },
    },
  };
}

/** A first run that has started and has no step done yet. */
const RUNNING_FIRST_RUN = { steps: { goal: false, model: false, firstPage: false }, skipped: false };

describe("panel scan: a finished scan persists the first-page step of a running first run", () => {
  it("a finished scan with blocks marks the first-page step done in storage and in the panel state", async () => {
    const area = memoryArea();
    const state = { ...stateWith(), firstRun: RUNNING_FIRST_RUN };
    const scan = scanHandlers({ api: apiWith(), area, state, draw: () => {} });
    await scan.onScan();
    expect((await loadFirstRun(area))?.steps.firstPage).toBe(true);
    expect(state.firstRun?.steps.firstPage).toBe(true);
  });

  it("a finished scan with no blocks persists nothing", async () => {
    const area = memoryArea();
    const state = { ...stateWith(), firstRun: RUNNING_FIRST_RUN };
    const scan = scanHandlers({ api: apiAnswering({ ...scanResult(), blocks: [] }), area, state, draw: () => {} });
    await scan.onScan();
    expect(area.values.has("firstRun")).toBe(false);
    expect(state.firstRun?.steps.firstPage).toBe(false);
  });

  it("a finished scan with no first run active creates no record in storage", async () => {
    const area = memoryArea();
    const state = { ...stateWith(), firstRun: null };
    const scan = scanHandlers({ api: apiWith(), area, state, draw: () => {} });
    await scan.onScan();
    expect(area.values.has("firstRun")).toBe(false);
    expect(state.firstRun).toBeNull();
  });
});

describe("panel scan rows: a refused page read", () => {
  it("a page read the background refuses fails the load: the jobs line shows Failed and no rows load", async () => {
    const client = rowsClient();
    const { state, scan } = makeScan(client, {
      runtime: {
        sendMessage: async (message: { type: string }) => {
          if (message.type === "panel:scanConcepts") return { ok: true as const, data: scanResult() };
          if (message.type === "panel:scanPage") return { ok: false as const, error: "page cannot be scanned: near_empty" };
          return { ok: true as const };
        },
      },
    });
    await scan.onScan();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
    expect(state.graph).toBeUndefined();
    expect(client.graphPage).not.toHaveBeenCalled();
  });
});

describe("panel scan: a scan the card starts drops the panel's read state", () => {
  it("a waiting event that opens a new strip drops the left-out lines of the panel's earlier scan", async () => {
    const { state, scan } = makeScan(rowsClient());
    await scan.onScan();
    expect(state.scanLeftOut).toBeDefined();
    applyScanProgress(state, { type: "scan:progress", chunkId: 0, state: "waiting", index: 0, total: 2 });
    expect(state.scanLeftOut).toBeUndefined();
  });
});

describe("panel scan rows", () => {
  it("loads the stored rows by page key and renders the concept name under its topic", async () => {
    const client = rowsClient();
    const { state, scan } = makeScan(client);
    await scan.onScan();
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toEqual(GRAPH_PAGE);
    state.graphSort = "topic";
    const tab = renderScanTab(state, handlers);
    expect(tab.textContent).toContain("Pregel");
    const topics = tab.querySelectorAll(".graph-topic");
    expect(topics).toHaveLength(1);
    expect(topics[0]?.textContent).toContain("Systems");
    expect(tab.textContent).not.toContain("Elsewhere");
  });

  it("a failed rescan shows its banner under the loaded rows, not instead of them", async () => {
    const { state, scan } = makeScan(rowsClient());
    await scan.onScan();
    expect(state.graph).toEqual(GRAPH_PAGE);
    state.status = { kind: "error", reason: "failed", failure: { code: "relay_timeout", detail: [] } };
    const tab = renderScanTab(state, handlers);
    expect(tab.textContent).toContain("Pregel");
    expect(tab.querySelector("p.banner")).not.toBeNull();
  });

  it("a failed rows read sets the failed line and the tab shows the empty copy", async () => {
    const client = rowsClient();
    client.graphPage.mockRejectedValue(new Error("500"));
    const { state, scan } = makeScan(client);
    await scan.onScan();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
    expect(state.graph).toBeUndefined();
    const tab = renderScanTab(state, handlers);
    expect(tab.querySelector("p.empty")).not.toBeNull();
    // The failed line renders on the jobs line (another tab than the scan screen).
    expect(renderJobsLine(state, handlers, "tracks")?.textContent).toContain("Failed");
  });

  it("a failed graphTopics load keeps the loaded rows and does not fail the scan", async () => {
    const client = rowsClient();
    client.graphTopics.mockRejectedValue(new Error("topics 500"));
    const { state, scan } = makeScan(client);
    await scan.onScan();
    expect(client.graphTopics).toHaveBeenCalled();
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.graphTopics).toEqual([]);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });

  it("a later scan wins the load race: the earlier scan's rows set neither rows nor failed line", async () => {
    const later: GraphPageOut = { ...GRAPH_PAGE, concepts: [{ id: 8, name: "Later", trust: "high" }] };
    let failA: (error: Error) => void = () => undefined;
    const client = rowsClient();
    client.graphPage
      .mockImplementationOnce(
        () =>
          new Promise<GraphPageOut>((_resolve, reject) => {
            failA = reject;
          }),
      )
      .mockResolvedValue(later);
    const { state, scan } = makeScan(client);
    const first = scan.onScan();
    await settle();
    const second = scan.onScan();
    await settle();
    failA(new Error("late"));
    await first;
    await second;
    expect(state.graph).toEqual(later);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });

  it("no rows wiring reads no rows", async () => {
    const state = stateWith();
    const scan = scanHandlers({ api: apiWith(), state, draw: () => {} });
    await scan.onScan();
    expect(state.graph).toBeUndefined();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });

  it("Stop reads Stopped with no error, records no jobs line and loads what is stored", async () => {
    const client = rowsClient();
    const { state, scan } = makeScan(client, {
      runtime: {
        sendMessage: async (message: { type: string }) => {
          if (message.type === "panel:scanConcepts") return new Promise<never>(() => {});
          if (message.type === "panel:scanPage") return { ok: true as const, data: PAGE };
          return { ok: true as const };
        },
      },
    });
    void scan.onScan();
    scan.onScanStop();
    await settle();
    await settle();
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.stopped);
    expect(renderScanTab(state, handlers).querySelector("p.banner")).toBeNull();
    expect(state.lastJob).toBeNull();
    expect(state.graph).toEqual(GRAPH_PAGE);
  });

  it("dropping the session makes a pending rows load change nothing", async () => {
    let answer: (page: GraphPageOut) => void = () => undefined;
    const client = rowsClient();
    client.graphPage.mockImplementation(
      () =>
        new Promise<GraphPageOut>((resolve) => {
          answer = resolve;
        }),
    );
    const { state, scan } = makeScan(client);
    const running = scan.onScan();
    await settle();
    clearPanelSession(state);
    answer(GRAPH_PAGE);
    await running;
    expect(state.graph).toBeUndefined();
  });
});

/** A panel api for a scan with the given chunk states, whose scanRetryChunk answers `retried`. */
function chunkRetryApi(chunks: ConceptScanResult["chunks"], retried: unknown, extra: Record<string, unknown> = {}) {
  return {
    runtime: {
      sendMessage: async (message: { type: string }) => {
        if (message.type === "panel:scanConcepts") return { ok: true as const, data: { ...scanResult(), ...extra, chunks } };
        if (message.type === "panel:scanPage") return { ok: true as const, data: PAGE };
        if (message.type === "panel:scanRetryChunk") return { ok: true as const, data: retried };
        return { ok: true as const };
      },
    },
  };
}

describe("panel scan rows after a chunk retry", () => {
  it("when every chunk failed, a successful chunk retry loads the rows and ends done", async () => {
    const client = rowsClient();
    const { state, scan } = makeScan(client, chunkRetryApi([{ chunkId: 0, state: "failed" }], { chunkId: 0, state: "done" }));
    await scan.onScan();
    expect(client.graphPage).not.toHaveBeenCalled();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
    await scan.onScanRetryChunk(0);
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
    expect(renderScanTab(state, handlers).textContent).toContain("Pregel");
  });

  it("a chunk retry whose rows read fails ends failed", async () => {
    const client = rowsClient();
    client.graphPage.mockRejectedValue(new Error("500"));
    const { state, scan } = makeScan(client, chunkRetryApi([{ chunkId: 0, state: "failed" }], { chunkId: 0, state: "done" }));
    await scan.onScan();
    await scan.onScanRetryChunk(0);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("a chunk retry that succeeds hides the left-out line of the scan before it", async () => {
    const api = chunkRetryApi([{ chunkId: 0, state: "failed" }], { chunkId: 0, state: "done" }, { secretBlocks: 2 });
    const { state, scan } = makeScan(rowsClient(), api);
    await scan.onScan();
    expect(state.scanLeftOut?.secretBlocks).toBe(2);
    await scan.onScanRetryChunk(0);
    expect(state.scanLeftOut).toBeUndefined();
  });
});

describe("panel scan: a refused chunk retry", () => {
  it("a retry the background refuses marks the failed chunk with the refusal and the strip shows its text", async () => {
    const api = chunkRetryApi(
      [
        { chunkId: 0, state: "done" },
        { chunkId: 1, state: "failed" },
      ],
      { error: "page cannot be scanned: near_empty", code: "near_empty" },
    );
    const { state, scan } = makeScan(rowsClient(), api);
    await scan.onScan();
    await scan.onScanRetryChunk(1);
    expect(state.scan?.chunks[1]).toMatchObject({ chunkId: 1, state: "failed", failedCode: "near_empty" });
    expect(renderScanTab(state, handlers).textContent).toContain(refusalText("near_empty"));
  });
});
