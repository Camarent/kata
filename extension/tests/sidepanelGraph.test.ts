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
import { scanHandlers } from "../src/sidepanelScan";
import { renderScanTab } from "../src/sidepanelViews";
import { renderJobsLine } from "../src/ui/panel/jobsLine";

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

function jobStatusOf(status: string): JobStatus {
  return { status, known: null, topic: null };
}

type GraphClient = Pick<CoreClient, "scanGraph" | "jobStatus" | "graphPage" | "graphTopics">;

/** A fake graph client: scanGraph records its input and returns job 42, jobStatus answers per `statuses`. */
function graphClient(
  statuses: string[],
): GraphClient & {
  scanGraph: ReturnType<typeof vi.fn>;
  jobStatus: ReturnType<typeof vi.fn>;
  graphPage: ReturnType<typeof vi.fn>;
  graphTopics: ReturnType<typeof vi.fn>;
} {
  let poll = 0;
  return {
    scanGraph: vi.fn(async (_input: ScanGraphInput) => 42),
    jobStatus: vi.fn(async () =>
      jobStatusOf(statuses[Math.min(poll++, statuses.length - 1)]),
    ),
    graphPage: vi.fn(async (_pageKey: string) => GRAPH_PAGE),
    graphTopics: vi.fn(async () => GRAPH_TOPICS),
  };
}

/** A panel api whose scanConcepts answers a finished result and scanPage answers the page fields. */
function apiWith(): {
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
          return { ok: true as const, data: PAGE };
        return { ok: true as const };
      },
    },
  };
}

function stateWith(): PanelState {
  return { session, status: { kind: "idle" } };
}

const handlers = { onScan: vi.fn() } as unknown as PanelHandlers;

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
