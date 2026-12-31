import { describe, expect, it, vi } from "vitest";
import type { ConceptScanResult, ScanChunkStatus } from "../src/conceptScan";
import {
  CoreHttpError,
  type CoreClient,
  type GraphPageOut,
  type GraphTopicOut,
} from "../src/coreClient";
import type { ScanProgressMessage } from "../src/messages";
import type { PanelHandlers } from "../src/types";
import type { PanelState } from "../src/sidepanelState";
import { applyScanProgress, scanHandlers } from "../src/sidepanelScan";
import { renderScanTab } from "../src/sidepanelViews";
import { renderJobsLine } from "../src/ui/panel/jobsLine";
import { SCAN_STATUS_COPY } from "../src/ui/strings";

/**
 * The stored page rows after each done part: the panel loads them (the page's graph view and the topic
 * tree) through one coalescing row loader reached by the progress listener, and no whole-page graph job
 * is queued. One test per claim C1-C11 of task-10.
 */

const session = { baseUrl: "http://localhost:8000", token: "t" };

/** The active page's fields, as the background's panel:scanPage reply carries them. */
const PAGE = {
  pageKey: "https://ex.test/p",
  url: "https://ex.test/p#top",
  title: "Example",
  text: "Body text",
};

/** The page of a page change: another key, another stored graph. */
const PAGE2 = {
  pageKey: "https://ex.test/other",
  url: "https://ex.test/other",
  title: "Other",
  text: "Other text",
};

const GRAPH_PAGE: GraphPageOut = {
  page_key: PAGE.pageKey,
  concepts: [{ id: 7, name: "Pregel", trust: "high" }],
  contexts: [],
  mentions: [],
  points: [],
};

const OTHER_GRAPH_PAGE: GraphPageOut = {
  page_key: PAGE2.pageKey,
  concepts: [{ id: 8, name: "Later", trust: "high" }],
  contexts: [],
  mentions: [],
  points: [],
};

const GRAPH_TOPICS: GraphTopicOut[] = [
  {
    id: 1,
    name: "Systems",
    concepts: [{ id: 7, name: "Pregel", trust: "high" }],
    children: [],
  },
];

/** A rows client whose calls the tests count. */
function rowsClient(
  graphPageImpl?: (pageKey: string) => Promise<GraphPageOut>,
) {
  return {
    jobStatus: vi.fn(async () => ({
      status: "done",
      known: null,
      topic: null,
    })),
    cancelJob: vi.fn(async () => undefined),
    graphPage: vi.fn(graphPageImpl ?? (async (_pageKey: string) => GRAPH_PAGE)),
    graphTopics: vi.fn(async () => GRAPH_TOPICS as GraphTopicOut[]),
    listConceptMarks: vi.fn(async () => []),
    getPageMarks: vi.fn(async () => null),
  };
}

type RowsClient = ReturnType<typeof rowsClient>;

/** A panel api over the given per-message answers; scanConcepts and scanPage may hold their reply. */
function makeApi(
  overrides: {
    scanConcepts?: () => unknown | Promise<unknown>;
    scanPage?: () => unknown | Promise<unknown>;
    scanPageOk?: boolean;
    scanRetryChunk?: (chunkId: number) => unknown;
  } = {},
) {
  return {
    runtime: {
      sendMessage: async (message: { type: string; chunkId?: number }) => {
        if (message.type === "panel:scanConcepts")
          return { ok: true as const, data: await overrides.scanConcepts?.() };
        if (message.type === "panel:scanPage") {
          if (overrides.scanPageOk === false)
            return { ok: false as const, error: "no page" };
          return {
            ok: true as const,
            data: (await overrides.scanPage?.()) ?? PAGE,
          };
        }
        if (message.type === "panel:scanRetryChunk")
          return {
            ok: true as const,
            data: overrides.scanRetryChunk?.(message.chunkId ?? 0),
          };
        return { ok: true as const };
      },
    },
  };
}

/** A finished scan result with the given chunk states. */
function resultWith(chunks: ScanChunkStatus[]): ConceptScanResult {
  return {
    areaId: 1,
    topicId: 2,
    area: "Area",
    topic: "Topic",
    blocks: [],
    chunks,
    badLines: 0,
  };
}

function stateWith(): PanelState {
  return { session, status: { kind: "idle" } };
}

const handlers = { onScan: vi.fn() } as unknown as PanelHandlers;

type Scan = ReturnType<typeof scanHandlers>;

/** One progress event through the panel's listener order: applyScanProgress, then the scan handler. */
function progress(
  scan: Scan,
  state: PanelState,
  message: Omit<ScanProgressMessage, "type">,
) {
  const full: ScanProgressMessage = { type: "scan:progress", ...message };
  applyScanProgress(state, full);
  scan.onScanProgress(full);
}

/** Lets the queued row loads and their continuations run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 0));
}

/** The state word the strip shows. */
function stripState(state: PanelState): string | null | undefined {
  return renderScanTab(state, handlers).querySelector(".scan-strip-state")
    ?.textContent;
}

/** A promise the test resolves by hand. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe("C1: a panel scan reloads the stored rows after each done chunk through one coalescing loader", () => {
  it("shows the first finished part's rows while a later part runs, and coalesces loads to one in flight plus one waiting", async () => {
    const state = stateWith();
    const loadGate = gate();
    let graphCalls = 0;
    const client = rowsClient(async () => {
      graphCalls += 1;
      if (graphCalls === 1) await loadGate.opened;
      return GRAPH_PAGE;
    });
    let releaseScan: (value: unknown) => void = () => {};
    const scanReply = new Promise<unknown>((resolve) => {
      releaseScan = resolve;
    });
    const scan = scanHandlers({
      api: makeApi({ scanConcepts: () => scanReply }),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    const running = scan.onScan();
    // Three planned chunks; the first finishes while its row load is held.
    progress(scan, state, { chunkId: 0, state: "waiting", index: 0, total: 3 });
    progress(scan, state, { chunkId: 1, state: "waiting", index: 1, total: 3 });
    progress(scan, state, { chunkId: 2, state: "waiting", index: 2, total: 3 });
    progress(scan, state, {
      chunkId: 0,
      state: "done",
      index: 0,
      position: 1,
      total: 3,
    });
    await settle();
    expect(client.graphPage).toHaveBeenCalledTimes(1);
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toBeUndefined();
    // Two more done events land while the load is in flight: they wait behind it as one load.
    progress(scan, state, {
      chunkId: 1,
      state: "done",
      index: 1,
      position: 2,
      total: 3,
    });
    progress(scan, state, {
      chunkId: 2,
      state: "done",
      index: 2,
      position: 3,
      total: 3,
    });
    loadGate.open();
    await settle();
    // One load in flight plus at most one waiting: three done events caused exactly two loads.
    expect(client.graphPage).toHaveBeenCalledTimes(2);
    expect(state.graph).toEqual(GRAPH_PAGE);
    // The panel's own strip ends with its reply.
    expect(state.scan?.running).toBe(true);
    releaseScan(resultWith([{ chunkId: 0, state: "done" }]));
    await running;
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.done);
  });

  it("shows the first finished part's rows while a later part is still running", async () => {
    const state = stateWith();
    const client = rowsClient();
    const scan = scanHandlers({
      api: makeApi({ scanConcepts: () => new Promise<unknown>(() => {}) }),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    void scan.onScan();
    progress(scan, state, { chunkId: 0, state: "waiting", index: 0, total: 2 });
    progress(scan, state, { chunkId: 1, state: "waiting", index: 1, total: 2 });
    progress(scan, state, {
      chunkId: 0,
      state: "done",
      index: 0,
      position: 1,
      total: 2,
    });
    await settle();
    // The first part's rows are shown while the second part still runs.
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.scan?.running).toBe(true);
    const tab = renderScanTab(state, handlers);
    expect(tab.textContent).toContain("Pregel");
    expect(tab.querySelector(".scan-strip-state")?.textContent).toBe(
      SCAN_STATUS_COPY.state.scanning,
    );
  });
});

describe("C2: a card-started scan reloads the stored rows after each done chunk", () => {
  it("loads the page rows and the topics after the card scan's done chunk", async () => {
    const state = stateWith();
    const client = rowsClient();
    const scan = scanHandlers({
      api: makeApi(),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    progress(scan, state, {
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 1,
      scanId: "card-1",
    });
    progress(scan, state, {
      chunkId: 0,
      state: "done",
      index: 0,
      position: 1,
      total: 1,
      scanId: "card-1",
    });
    await settle();
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(client.graphTopics).toHaveBeenCalled();
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.graphTopics).toEqual(GRAPH_TOPICS);
    expect(state.scan?.running).toBe(false);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });
});

describe("C3: a rescan on page change reloads the stored rows after each done chunk", () => {
  it("loads the new page's rows once the new scan's chunk is done", async () => {
    const state = stateWith();
    const client = rowsClient();
    let page = PAGE;
    const scan = scanHandlers({
      api: makeApi({ scanPage: () => page }),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    progress(scan, state, {
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 1,
      scanId: "scan-a",
    });
    progress(scan, state, {
      chunkId: 0,
      state: "done",
      index: 0,
      position: 1,
      total: 1,
      scanId: "scan-a",
    });
    await settle();
    expect(state.graph).toEqual(GRAPH_PAGE);
    // The page changes and the page is rescanned: the new run's done chunk reloads the rows.
    page = PAGE2;
    client.graphPage = vi.fn(async () => OTHER_GRAPH_PAGE);
    progress(scan, state, {
      chunkId: 5,
      state: "waiting",
      index: 0,
      total: 1,
      scanId: "scan-b",
    });
    expect(state.scan?.running).toBe(true);
    progress(scan, state, {
      chunkId: 5,
      state: "done",
      index: 0,
      position: 1,
      total: 1,
      scanId: "scan-b",
    });
    await settle();
    expect(client.graphPage).toHaveBeenCalledWith(PAGE2.pageKey);
    expect(state.graph).toEqual(OTHER_GRAPH_PAGE);
    expect(state.scan?.running).toBe(false);
  });
});

describe("C4: the strip and the jobs line read Done only after the last part's rows loaded", () => {
  it("waits for the final row load, and a failed final load reads Failed and keeps the rows shown", async () => {
    // A panel scan whose final row load is held: the strip and the jobs line still read running.
    const state = stateWith();
    const loadGate = gate();
    let graphCalls = 0;
    const client = rowsClient(async () => {
      graphCalls += 1;
      if (graphCalls === 1) await loadGate.opened;
      return GRAPH_PAGE;
    });
    const scan = scanHandlers({
      api: makeApi({
        scanConcepts: () => resultWith([{ chunkId: 0, state: "done" }]),
      }),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    const running = scan.onScan();
    progress(scan, state, { chunkId: 0, state: "waiting", index: 0, total: 1 });
    progress(scan, state, {
      chunkId: 0,
      state: "done",
      index: 0,
      position: 1,
      total: 1,
    });
    await settle();
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.scanning);
    expect(renderJobsLine(state, handlers, "tracks")?.textContent).toContain(
      SCAN_STATUS_COPY.state.scanning,
    );
    loadGate.open();
    await running;
    await settle();
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.done);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
    expect(renderJobsLine(state, handlers, "tracks")?.textContent).toContain(
      SCAN_STATUS_COPY.state.done,
    );

    // A card scan on a page whose read is refused: the final load fails, the rows shown stay.
    const refusedClient = rowsClient();
    const refusedScan = scanHandlers({
      api: makeApi({ scanPageOk: false }),
      state,
      draw: () => {},
      graph: {
        client: () =>
          refusedClient as unknown as Pick<
            CoreClient,
            "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks"
          >,
      },
    });
    progress(refusedScan, state, {
      chunkId: 9,
      state: "waiting",
      index: 0,
      total: 1,
      scanId: "scan-c",
    });
    progress(refusedScan, state, {
      chunkId: 9,
      state: "done",
      index: 0,
      position: 1,
      total: 1,
      scanId: "scan-c",
    });
    await settle();
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.failed);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
    // The rows the earlier load showed are kept.
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(refusedClient.graphPage).not.toHaveBeenCalled();
  });

  it("a page with no stored graph (404) loads as no concepts: the strip reads Done, not Failed", async () => {
    const state = stateWith();
    const client = rowsClient(async () => {
      throw new CoreHttpError(404);
    });
    const scan = scanHandlers({
      api: makeApi({
        scanConcepts: () => resultWith([{ chunkId: 0, state: "done" }]),
      }),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    const running = scan.onScan();
    progress(scan, state, { chunkId: 0, state: "waiting", index: 0, total: 1 });
    progress(scan, state, {
      chunkId: 0,
      state: "done",
      index: 0,
      position: 1,
      total: 1,
    });
    await running;
    await settle();
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toBeNull();
    expect(state.graphTopics).toEqual([]);
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.done);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });
});

describe("C5: a chunk retry reloads the rows; a failed part keeps its Retry", () => {
  it("a done retry reloads the stored rows, a failed retry keeps the failed chunk's Retry button", async () => {
    const state = stateWith();
    const client = rowsClient();
    let retryData: unknown = { chunkId: 0, state: "done" };
    const scan = scanHandlers({
      api: makeApi({
        scanConcepts: () =>
          resultWith([
            { chunkId: 0, state: "failed" as const, code: "relay_timeout" },
          ]),
        scanRetryChunk: () => retryData,
      }),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    await scan.onScan();
    expect(state.scan?.chunks[0]?.state).toBe("failed");
    // A retry that ends done reloads the rows.
    await scan.onScanRetryChunk(0);
    await settle();
    expect(state.scan?.chunks[0]?.state).toBe("done");
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toEqual(GRAPH_PAGE);
    // A retry that ends failed keeps the failed chunk's Retry button.
    retryData = { chunkId: 0, state: "failed", failedCode: "relay_timeout" };
    state.scan = {
      running: false,
      chunks: [
        {
          chunkId: 0,
          state: "failed",
          position: 1,
          total: 2,
          failedCode: "relay_timeout",
        },
        { chunkId: 1, state: "done", position: 2, total: 2 },
      ],
    };
    await scan.onScanRetryChunk(0);
    expect(state.scan?.chunks[0]?.state).toBe("failed");
    const tab = renderScanTab(state, handlers);
    const row = tab.querySelector("li.scan-failed-chunk");
    expect(row).not.toBeNull();
    expect(row?.querySelector("button.scan-retry")).not.toBeNull();
  });
});

describe("C6: Stop loads what is stored", () => {
  it("queues a row load of the stored page on Stop", async () => {
    const state = stateWith();
    const client = rowsClient();
    const scan = scanHandlers({
      api: makeApi({ scanConcepts: () => new Promise<unknown>(() => {}) }),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    void scan.onScan();
    progress(scan, state, { chunkId: 0, state: "waiting", index: 0, total: 1 });
    scan.onScanStop();
    await settle();
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.scan?.stopped).toBe(true);
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.stopped);
  });
});

describe("C7: a fatal failure keeps one message and one retry button and shows the done parts' rows", () => {
  it("renders one error message and one scan-retry-scan over the loaded rows", async () => {
    const state = stateWith();
    const client = rowsClient();
    let answerScan: (value: unknown) => void = () => {};
    const scanReply = new Promise<unknown>((resolve) => {
      answerScan = resolve;
    });
    const scan = scanHandlers({
      api: makeApi({ scanConcepts: () => scanReply }),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    const running = scan.onScan();
    progress(scan, state, { chunkId: 0, state: "waiting", index: 0, total: 2 });
    progress(scan, state, { chunkId: 1, state: "waiting", index: 1, total: 2 });
    progress(scan, state, {
      chunkId: 0,
      state: "done",
      index: 0,
      position: 1,
      total: 2,
    });
    await settle();
    progress(scan, state, {
      chunkId: 1,
      state: "failed",
      index: 1,
      position: 2,
      total: 2,
      failedCode: "no_credit",
    });
    answerScan(
      resultWith([
        { chunkId: 0, state: "done" },
        { chunkId: 1, state: "failed", code: "no_credit" },
      ]),
    );
    await running;
    expect(state.scanFatal?.code).toBe("no_credit");
    const tab = renderScanTab(state, handlers);
    expect(tab.querySelectorAll(".scan-error-message")).toHaveLength(1);
    // A partial failure with a fatal code keeps the whole-scan Retry: scanStrip shows scan-retry-scan when fatalCode is set.
    expect(tab.querySelectorAll("button.scan-retry-scan")).toHaveLength(1);
    // The rows of the done part are shown.
    expect(tab.textContent).toContain("Pregel");
  });
});

describe("C8: the stored rows on panel open work as before", () => {
  it("loadStoredGraph reads the page's rows and queues no job", async () => {
    const state = stateWith();
    const client = rowsClient();
    const scan = scanHandlers({
      api: makeApi(),
      state,
      draw: () => {},
      graph: { client: () => client as unknown as RowsClient },
    });
    await scan.loadStoredGraph();
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(client.graphTopics).toHaveBeenCalled();
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(client.jobStatus).not.toHaveBeenCalled();
    expect(renderScanTab(state, handlers).textContent).toContain("Pregel");
  });
});

describe("C9: exam mode loads no rows", () => {
  it("a done chunk in exam mode queues no row load", async () => {
    const state: PanelState = {
      session,
      status: { kind: "idle" },
      examMode: true,
    };
    const client = rowsClient();
    const scan = scanHandlers({
      api: makeApi(),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    progress(scan, state, {
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 1,
      scanId: "exam-1",
    });
    progress(scan, state, {
      chunkId: 0,
      state: "done",
      index: 0,
      position: 1,
      total: 1,
      scanId: "exam-1",
    });
    await settle();
    expect(client.graphPage).not.toHaveBeenCalled();
    expect(state.graph).toBeUndefined();
  });
});

describe("C10: a late load of an older scan changes nothing", () => {
  it("an older scan's row load that lands after a newer scan started writes nothing", async () => {
    const state = stateWith();
    const loadGate = gate();
    let graphCalls = 0;
    const client = rowsClient(async () => {
      graphCalls += 1;
      if (graphCalls === 1) await loadGate.opened;
      return GRAPH_PAGE;
    });
    const scan = scanHandlers({
      api: makeApi(),
      state,
      draw: () => {},
      graph: {
        client: () =>
          client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks">,
      },
    });
    // Scan A's done chunk starts a row load that is held.
    progress(scan, state, {
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 1,
      scanId: "scan-a",
    });
    progress(scan, state, {
      chunkId: 0,
      state: "done",
      index: 0,
      position: 1,
      total: 1,
      scanId: "scan-a",
    });
    await settle();
    expect(client.graphPage).toHaveBeenCalledTimes(1);
    // A rescan (new scan id) opens a new strip while scan A's load is still in flight.
    progress(scan, state, {
      chunkId: 5,
      state: "waiting",
      index: 0,
      total: 1,
      scanId: "scan-b",
    });
    loadGate.open();
    await settle();
    // The late load of scan A changed nothing.
    expect(state.graph).toBeUndefined();
    expect(client.graphPage).toHaveBeenCalledTimes(1);
    // The new scan's done chunk loads its rows.
    progress(scan, state, {
      chunkId: 5,
      state: "done",
      index: 0,
      position: 1,
      total: 1,
      scanId: "scan-b",
    });
    await settle();
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(client.graphPage).toHaveBeenCalledTimes(2);
  });
});

describe("C11: no scan.graph job is queued and no graph part state exists", () => {
  it("a panel scan queues no graph job and keeps no graph part state", async () => {
    const state = stateWith();
    const client = rowsClient();
    const scan = scanHandlers({
      api: makeApi({
        scanConcepts: () => resultWith([{ chunkId: 0, state: "done" }]),
      }),
      state,
      draw: () => {},
      graph: { client: () => client as unknown as RowsClient },
    });
    await scan.onScan();
    expect(client.jobStatus).not.toHaveBeenCalled();
    expect(client.cancelJob).not.toHaveBeenCalled();
    expect("graphPartFailures" in state).toBe(false);
    expect("fatalGraphParts" in state).toBe(false);
    // The rows of the done chunk still load.
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toEqual(GRAPH_PAGE);
  });
});
