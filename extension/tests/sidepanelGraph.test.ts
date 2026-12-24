import { describe, expect, it, vi } from "vitest";
import type { ConceptScanResult } from "../src/conceptScan";
import type {
  CoreClient,
  GraphPageOut,
  GraphTopicOut,
  JobStatus,
  ScanGraphInput,
} from "../src/coreClient";
import type { PanelHandlers } from "../src/types";
import type { PanelState } from "../src/sidepanelState";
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

function jobStatusOf(status: string, output?: Record<string, unknown>): JobStatus {
  return { status, known: null, topic: null, ...(output === undefined ? {} : { output }) };
}

type GraphClient = Pick<CoreClient, "scanGraph" | "jobStatus" | "cancelJob" | "graphPage" | "graphTopics">;

/** A fake graph client: scanGraph records its input and returns job 42, jobStatus answers per `statuses`. */
function graphClient(
  statuses: string[],
): GraphClient & {
  scanGraph: ReturnType<typeof vi.fn>;
  jobStatus: ReturnType<typeof vi.fn>;
  graphPage: ReturnType<typeof vi.fn>;
  graphTopics: ReturnType<typeof vi.fn>;
  cancelJob: ReturnType<typeof vi.fn>;
} {
  let poll = 0;
  return {
    scanGraph: vi.fn(async (_input: ScanGraphInput) => 42),
    jobStatus: vi.fn(async () =>
      jobStatusOf(statuses[Math.min(poll++, statuses.length - 1)]),
    ),
    graphPage: vi.fn(async (_pageKey: string) => GRAPH_PAGE),
    graphTopics: vi.fn(async () => GRAPH_TOPICS),
    cancelJob: vi.fn(async (_id: number) => undefined),
  };
}

/** A panel api whose scanConcepts answers a finished result and scanPage answers the page fields. */
function apiWith(page: typeof PAGE = PAGE): {
  runtime: {
    sendMessage: (message: {
      type: string;
    }) => Promise<{ ok: true; data?: unknown }>;
  };
} {
  return {
    runtime: {
      sendMessage: async (message) => {
        if (message.type === "panel:scanConcepts")
          return { ok: true as const, data: scanResult() };
        if (message.type === "panel:scanPage")
          return { ok: true as const, data: page };
        return { ok: true as const };
      },
    },
  };
}

function stateWith(): PanelState {
  return { session, status: { kind: "idle" } };
}

const handlers = { onScan: vi.fn() } as unknown as PanelHandlers;

/** Clicks the Stop button the strip draws for `state`; false when the strip draws none. */
function clickStripStop(state: PanelState, scan: { onScanStop: () => void }): boolean {
  const tab = renderScanTab(state, { ...handlers, onScanStop: () => scan.onScanStop() });
  const button = tab.querySelector<HTMLButtonElement>(".scan-stop");
  button?.click();
  return button !== null;
}

/** The state word the strip shows. */
function stripState(state: PanelState): string | null | undefined {
  return renderScanTab(state, handlers).querySelector(".scan-strip-state")?.textContent;
}

describe("panel scan graph: a refused graph page read", () => {
  it("a graph page read the background refuses fails the graph: the jobs line shows Failed and no graph loads", async () => {
    const state = stateWith();
    const api = {
      runtime: {
        sendMessage: async (message: { type: string }) => {
          if (message.type === "panel:scanConcepts")
            return { ok: true as const, data: scanResult() };
          if (message.type === "panel:scanPage")
            return {
              ok: false as const,
              error: "page cannot be scanned: near_empty",
            };
          return { ok: true as const };
        },
      },
    };
    const scan = scanHandlers({
      api,
      state,
      draw: () => {},
      graph: {
        client: () => partClient(new Set()),
        pollMs: 0,
        maxWaitMs: 1000,
      },
    });
    await scan.onScan();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
    expect(state.graph).toBeUndefined();
  });
});

describe("panel scan: a scan the card starts drops the panel's read state", () => {
  it("a waiting event that opens a new strip drops the failed parts of the panel's earlier scan", async () => {
    const client = partClient(new Set([1]));
    const { state } = await scanText(client, TWO_PART_TEXT);
    expect(state.graphPartFailures).toHaveLength(1);
    applyScanProgress(state, {
      type: "scan:progress",
      chunkId: 0,
      state: "waiting",
      index: 0,
      total: 2,
    });
    expect(state.graphPartFailures).toBeUndefined();
    expect(state.scanLeftOut).toBeUndefined();
  });
});

describe("panel scan graph", () => {
  it("queues scan.graph with page_key, url, title and text, then loads the graph and renders the concept name", async () => {
    const state = stateWith();
    const client = graphClient(["done"]);
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0 },
    });
    await scan.onScan();
    expect(client.scanGraph).toHaveBeenCalledWith({
      pageKey: PAGE.pageKey,
      url: PAGE.url,
      title: PAGE.title,
      text: PAGE.text,
      partIndex: 0,
      partTotal: 1,
    });
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toEqual(GRAPH_PAGE);
    const tab = renderScanTab(state, handlers);
    expect(tab.textContent).toContain("Pregel");
    const topics = tab.querySelectorAll(".graph-topic");
    expect(topics).toHaveLength(1);
    expect(topics[0]?.textContent).toContain("Systems");
    expect(tab.textContent).not.toContain("Elsewhere");
  });

  it("a failed rescan shows its banner under the loaded graph, not instead of it", async () => {
    const state = stateWith();
    const client = graphClient(["done"]);
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0 },
    });
    await scan.onScan();
    expect(state.graph).toEqual(GRAPH_PAGE);
    state.status = { kind: "error", reason: "failed", failure: { code: "relay_timeout", detail: [] } };
    const tab = renderScanTab(state, handlers);
    expect(tab.textContent).toContain("Pregel");
    expect(tab.querySelector("p.banner")).not.toBeNull();
  });

  it("polls the graph job until it is done", async () => {
    const state = stateWith();
    const client = graphClient(["running", "running", "done"]);
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0 },
    });
    await scan.onScan();
    expect(client.jobStatus).toHaveBeenCalledTimes(3);
    expect(client.jobStatus).toHaveBeenCalledWith(42);
    expect(state.graph).toEqual(GRAPH_PAGE);
  });

  it("a graph job failure sets the failed line and the tab shows the empty copy", async () => {
    const state = stateWith();
    const client = graphClient(["failed"]);
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0 },
    });
    await scan.onScan();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
    expect(state.graph).toBeUndefined();
    const tab = renderScanTab(state, handlers);
    expect(tab.querySelector("p.empty")).not.toBeNull();
    // The failed line renders on the jobs line (another tab than the scan screen).
    const line = renderJobsLine(state, handlers, "tracks");
    expect(line?.textContent).toContain("Failed");
  });

  it("a failed graphTopics load keeps the loaded graph view and does not fail the job", async () => {
    const state = stateWith();
    const client = graphClient(["done"]);
    client.graphTopics = vi.fn(async () => {
      throw new Error("topics 500");
    });
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0 },
    });
    await scan.onScan();
    expect(client.graphTopics).toHaveBeenCalled();
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.graphTopics).toEqual([]);
    expect(state.lastJob).not.toEqual({ kind: "scan", outcome: "failed" });
  });

  it("a later scan wins the graph race: the earlier graph job sets neither graph nor failed line", async () => {
    const state = stateWith();
    // Scan A's graph job stays running until released, then fails.
    let releaseA: (status: JobStatus) => void = () => undefined;
    const gateA = new Promise<JobStatus>((resolve) => {
      releaseA = resolve;
    });
    const clientA: GraphClient = {
      scanGraph: vi.fn(async (_input: ScanGraphInput) => 42),
      jobStatus: vi.fn(async () => gateA),
      graphPage: vi.fn(async (_pageKey: string) => GRAPH_PAGE),
      graphTopics: vi.fn(async () => GRAPH_TOPICS),
      cancelJob: vi.fn(),
    };
    const clientB = graphClient(["done"]);
    const graphPageB: GraphPageOut = { ...GRAPH_PAGE, concepts: [{ id: 8, name: "Later", trust: "high" }] };
    clientB.graphPage = vi.fn(async (_pageKey: string) => graphPageB);
    const clients = [clientA, clientB];
    // Scan A's concepts reply stays pending until released, so scan B starts only after A's scan ended.
    let releaseScanA: (reply: { ok: true; data: unknown }) => void = () => undefined;
    const scanAReply = new Promise<{ ok: true; data: unknown }>((resolve) => {
      releaseScanA = resolve;
    });
    let conceptsCalls = 0;
    const api = {
      runtime: {
        sendMessage: async (message: { type: string }) => {
          if (message.type === "panel:scanConcepts") {
            conceptsCalls += 1;
            return conceptsCalls === 1 ? scanAReply : { ok: true as const, data: scanResult() };
          }
          if (message.type === "panel:scanPage") return { ok: true as const, data: PAGE };
          return { ok: true as const };
        },
      },
    };
    const scan = scanHandlers({
      api,
      state,
      draw: () => {},
      graph: { client: () => clients.shift() ?? null, pollMs: 0 },
    });
    const first = scan.onScan();
    releaseScanA({ ok: true, data: scanResult() });
    // Let scan A finish its scan part and reach its graph poll.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = scan.onScan();
    releaseA(jobStatusOf("failed"));
    await first;
    await second;
    expect(clientA.graphPage).not.toHaveBeenCalled();
    expect(state.graph).toEqual(graphPageB);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });

  it("no graph wiring queues no graph job", async () => {
    const state = stateWith();
    const scan = scanHandlers({ api: apiWith(), state, draw: () => {} });
    await scan.onScan();
    expect(state.graph).toBeUndefined();
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
  });
});

/** A page text of two graph parts: each paragraph alone is 3000 bytes or more, so they cannot share a part. */
const TWO_PART_TEXT = `${"alpha ".repeat(500)}\n\n${"beta ".repeat(500)}`;

/**
 * A graph client whose part jobs fail for the part indexes in `failing`; a failing index can be cleared. A done
 * part answers the bad_lines of its index in `badLines` (none when absent).
 */
function partClient(failing: Set<number>, badLines: Record<number, number> = {}) {
  const indexOfJob = new Map<number, number>();
  let nextId = 100;
  return {
    scanGraph: vi.fn(async (input: ScanGraphInput) => {
      const jobId = nextId++;
      indexOfJob.set(jobId, input.partIndex);
      return jobId;
    }),
    jobStatus: vi.fn(async (jobId: number) => {
      const index = indexOfJob.get(jobId) ?? -1;
      return failing.has(index)
        ? jobStatusOf("failed")
        : jobStatusOf("done", { bad_lines: badLines[index] ?? 0 });
    }),
    cancelJob: vi.fn(async (_jobId: number) => undefined),
    graphPage: vi.fn(async (_pageKey: string) => GRAPH_PAGE),
    graphTopics: vi.fn(async () => GRAPH_TOPICS),
  };
}

/** Panel handlers and state for a page of `text`, read through the given graph client. */
function makeScan(client: GraphClient, text: string) {
  const state = stateWith();
  const scan = scanHandlers({
    api: apiWith({ ...PAGE, text }),
    state,
    draw: () => {},
    graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
  });
  return { state, scan };
}

/** Runs a scan of `text` through a fresh panel state and the given graph client. */
async function scanText(client: GraphClient, text: string) {
  const made = makeScan(client, text);
  await made.scan.onScan();
  return made;
}

describe("panel scan graph in parts", () => {
  it("a failed part leaves the other part's graph shown and names the failed part", async () => {
    const client = partClient(new Set([1]));
    const { state } = await scanText(client, TWO_PART_TEXT);
    expect(client.scanGraph).toHaveBeenCalledTimes(2);
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.graphPartFailures?.map((part) => part.partIndex)).toEqual([1]);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });

  it("a retry queues only the failed part, with its text, index and total, then clears the failure", async () => {
    const failing = new Set([1]);
    const client = partClient(failing);
    const { state, scan } = await scanText(client, TWO_PART_TEXT);
    const failedInput = client.scanGraph.mock.calls[1]?.[0];
    failing.clear();
    await scan.onGraphPartRetry(1);
    expect(client.scanGraph).toHaveBeenCalledTimes(3);
    expect(client.scanGraph.mock.calls[2]?.[0]).toEqual(failedInput);
    expect(state.graphPartFailures).toBeUndefined();
    expect(state.lastJob?.outcome).not.toBe("failed");
    expect(client.graphPage).toHaveBeenCalledTimes(2);
  });

  it("when every part failed, the scan reads failed and no graph is shown", async () => {
    const client = partClient(new Set([0, 1]));
    const { state } = await scanText(client, TWO_PART_TEXT);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
    expect(state.graph).toBeUndefined();
    expect(state.graphPartFailures).toHaveLength(2);
  });

  it("Stop during the graph read cancels each open part job once and reads Stopped with no error", async () => {
    const client = partClient(new Set());
    const { state, scan } = makeScan(client, TWO_PART_TEXT);
    let clicked = false;
    client.jobStatus.mockImplementation(async () => {
      clicked = clickStripStop(state, scan) || clicked;
      return jobStatusOf("running");
    });
    await scan.onScan();
    expect(clicked).toBe(true);
    expect(client.cancelJob.mock.calls.map((call) => call[0])).toEqual([100, 101]);
    expect(client.scanGraph).toHaveBeenCalledTimes(2);
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.stopped);
    expect(renderScanTab(state, handlers).querySelector("p.banner")).toBeNull();
    expect(state.lastJob?.outcome).not.toBe("failed");
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toEqual(GRAPH_PAGE);
  });

  it("during a part retry the strip draws Stop, and Stop cancels that job and keeps the part failed", async () => {
    const failing = new Set([1]);
    const client = partClient(failing);
    const { state, scan } = await scanText(client, TWO_PART_TEXT);
    failing.clear();
    let clicked = false;
    client.jobStatus.mockImplementationOnce(async () => {
      clicked = clickStripStop(state, scan);
      return jobStatusOf("running");
    });
    await scan.onGraphPartRetry(1);
    expect(clicked).toBe(true);
    expect(client.cancelJob.mock.calls.map((call) => call[0])).toEqual([102]);
    expect(state.graphPartFailures?.map((part) => part.partIndex)).toEqual([1]);
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.stopped);
    // The part can be retried, and the successful retry no longer reads Stopped.
    await scan.onGraphPartRetry(1);
    expect(state.graphPartFailures).toBeUndefined();
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.done);
  });

  it("a retry pressed while another part retry is pending queues nothing and leaves that retry to finish", async () => {
    const failing = new Set([0, 1]);
    const client = partClient(failing);
    const { state, scan } = await scanText(client, TWO_PART_TEXT);
    failing.clear();
    await Promise.all([scan.onGraphPartRetry(0), scan.onGraphPartRetry(1)]);
    expect(client.scanGraph).toHaveBeenCalledTimes(3);
    expect(state.graphPartFailures?.map((part) => part.partIndex)).toEqual([1]);
    await scan.onGraphPartRetry(1);
    expect(state.graphPartFailures).toBeUndefined();
  });

  it("a new scan drops the failed parts and bad lines of the earlier page", async () => {
    const client = partClient(new Set([1]), { 0: 2 });
    const api = apiWith({ ...PAGE, text: TWO_PART_TEXT });
    let scans = 0;
    const state = stateWith();
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message: { type: string }) => {
            if (message.type !== "panel:scanConcepts") return api.runtime.sendMessage(message);
            scans += 1;
            return { ok: true as const, data: scans === 1 ? scanResult() : { error: "no blocks" } };
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    await scan.onScan();
    expect(state.graphPartFailures).toHaveLength(1);
    await scan.onScan();
    expect(state.graphPartFailures).toBeUndefined();
    await scan.onGraphPartRetry(1);
    expect(client.scanGraph).toHaveBeenCalledTimes(2);
  });

  it("dropping the session drops the failed parts", async () => {
    const { state } = await scanText(partClient(new Set([1]), { 0: 2 }), TWO_PART_TEXT);
    clearPanelSession(state);
    expect(state.graphPartFailures).toBeUndefined();
  });
});

/** One macrotask: lets the queued scan reply and graph read reach their pending request. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("panel scan graph: queued Stop and chunk retry", () => {
  it("Stop while a part's queue request is pending cancels that job once and never polls it", async () => {
    const client = partClient(new Set());
    let answerQueue: (jobId: number) => void = () => undefined;
    client.scanGraph.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          answerQueue = resolve;
        }),
    );
    // One part only: the pending request is the read's only job.
    const { state, scan } = makeScan(client, PAGE.text);
    const running = scan.onScan();
    await settle();
    scan.onScanStop();
    answerQueue(555);
    await running;
    expect(client.cancelJob.mock.calls.map((call) => call[0])).toEqual([555]);
    expect(client.jobStatus).not.toHaveBeenCalledWith(555);
    expect(state.scan?.stopped).toBe(true);
  });
});

/** A panel api for a scan whose only chunk failed: the page has `text`, and scanRetryChunk answers `retried`. */
function chunkRetryApi(text: string, retried: "done" | "failed") {
  const failedResult = { ...scanResult(), chunks: [{ chunkId: 0, state: "failed" as const }] };
  return {
    runtime: {
      sendMessage: async (message: { type: string }) => {
        if (message.type === "panel:scanConcepts") return { ok: true as const, data: failedResult };
        if (message.type === "panel:scanPage") return { ok: true as const, data: { ...PAGE, text } };
        if (message.type === "panel:scanRetryChunk") {
          return { ok: true as const, data: { chunkId: 0, state: retried } };
        }
        return { ok: true as const };
      },
    },
  };
}

describe("panel scan graph after a chunk retry", () => {
  it("when every chunk failed, a successful chunk retry queues every part once and shows the rows", async () => {
    const client = partClient(new Set());
    const state = stateWith();
    const scan = scanHandlers({
      api: chunkRetryApi(TWO_PART_TEXT, "done"),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    await scan.onScan();
    expect(client.scanGraph).not.toHaveBeenCalled();
    await scan.onScanRetryChunk(0);
    expect(client.scanGraph).toHaveBeenCalledTimes(2);
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "done" });
    expect(renderScanTab(state, handlers).textContent).toContain("Pregel");
  });

  it("Stop in the graph read of a chunk retry cancels each open part job and records no jobs line", async () => {
    const client = partClient(new Set());
    const state = stateWith();
    const scan = scanHandlers({
      api: chunkRetryApi(TWO_PART_TEXT, "done"),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    await scan.onScan();
    let clicked = false;
    client.jobStatus.mockImplementation(async () => {
      clicked = clickStripStop(state, scan) || clicked;
      return jobStatusOf("running");
    });
    await scan.onScanRetryChunk(0);
    expect(clicked).toBe(true);
    expect(stripState(state)).toBe(SCAN_STATUS_COPY.state.stopped);
    expect(client.cancelJob.mock.calls.map((call) => call[0])).toEqual([100, 101]);
    expect(state.scan?.stopped).toBe(true);
    expect(state.lastJob).toBeNull();
  });

  it("a chunk retry that succeeds hides the left-out line of the scan before it", async () => {
    const client = partClient(new Set());
    const state = stateWith();
    const failedWithLeftOut = { ...scanResult(), secretBlocks: 2, chunks: [{ chunkId: 0, state: "failed" as const }] };
    const api = {
      runtime: {
        sendMessage: async (message: { type: string }) => {
          if (message.type === "panel:scanConcepts") return { ok: true as const, data: failedWithLeftOut };
          if (message.type === "panel:scanPage") return { ok: true as const, data: { ...PAGE, text: TWO_PART_TEXT } };
          if (message.type === "panel:scanRetryChunk") return { ok: true as const, data: { chunkId: 0, state: "done" } };
          return { ok: true as const };
        },
      },
    };
    const scan = scanHandlers({
      api,
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    await scan.onScan();
    expect(state.scanLeftOut?.secretBlocks).toBe(2);
    await scan.onScanRetryChunk(0);
    expect(state.scanLeftOut).toBeUndefined();
  });
});

describe("panel scan: a refused chunk retry", () => {
  it("a retry the background refuses marks the failed chunk with the refusal and the strip shows its text", async () => {
    const failedResult = {
      ...scanResult(),
      chunks: [
        { chunkId: 0, state: "done" as const },
        { chunkId: 1, state: "failed" as const },
      ],
    };
    const api = {
      runtime: {
        sendMessage: async (message: { type: string }) => {
          if (message.type === "panel:scanConcepts") return { ok: true as const, data: failedResult };
          if (message.type === "panel:scanPage") return { ok: true as const, data: PAGE };
          if (message.type === "panel:scanRetryChunk")
            return { ok: true as const, data: { error: "page cannot be scanned: near_empty", code: "near_empty" } };
          return { ok: true as const };
        },
      },
    };
    const state = stateWith();
    const scan = scanHandlers({
      api,
      state,
      draw: () => {},
      graph: { client: () => partClient(new Set()), pollMs: 0, maxWaitMs: 1000 },
    });
    await scan.onScan();
    await scan.onScanRetryChunk(1);
    expect(state.scan?.chunks[1]).toMatchObject({ chunkId: 1, state: "failed", failedCode: "near_empty" });
    expect(renderScanTab(state, handlers).textContent).toContain(refusalText("near_empty"));
  });
});
