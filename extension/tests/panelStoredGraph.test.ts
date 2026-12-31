import { describe, expect, it, vi } from "vitest";
import type { ConceptScanResult } from "../src/conceptScan";
import type {
  CoreClient,
  GraphPageOut,
  GraphTopicOut,
} from "../src/coreClient";
import type { PanelHandlers } from "../src/types";
import type { PanelState } from "../src/sidepanelState";
import { scanHandlers } from "../src/sidepanelScan";
import { examModeWiring } from "../src/sidepanelExamMode";
import { renderScanTab } from "../src/sidepanelViews";
import { recordConceptState } from "../src/sidepanelMiniQuiz";

const session = { baseUrl: "http://localhost:8000" };

const LOADING_LINE = "Loading concepts...";
const EMPTY_LINE = "Scan a page to see its concepts.";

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

/** The stored graph of the page: one concept ref. */
const GRAPH_PAGE: GraphPageOut = {
  page_key: PAGE.pageKey,
  concepts: [{ id: 7, name: "Pregel", trust: "high" }],
  contexts: [],
  mentions: [],
  points: [],
};

/** A graph that a stale read would carry: a different concept name. */
const STALE_GRAPH_PAGE: GraphPageOut = {
  ...GRAPH_PAGE,
  concepts: [{ id: 8, name: "Stale", trust: "high" }],
};

const GRAPH_TOPICS: GraphTopicOut[] = [
  {
    id: 1,
    name: "Systems",
    concepts: [{ id: 7, name: "Pregel", trust: "high" }],
    children: [],
  },
];

type GraphClient = Pick<
  CoreClient,
  | "jobStatus"
  | "cancelJob"
  | "graphPage"
  | "graphTopics"
  | "listConceptMarks"
  | "getPageMarks"
>;

/** A fake graph client whose calls are recorded; jobStatus answers "done" unless a test replaces it. */
function graphClient(): GraphClient & {
  graphPage: ReturnType<typeof vi.fn>;
} {
  return {
    jobStatus: vi.fn(async () => ({
      status: "done",
      known: null,
      topic: null,
    })),
    graphPage: vi.fn(async (_pageKey: string) => GRAPH_PAGE),
    graphTopics: vi.fn(async () => GRAPH_TOPICS),
    listConceptMarks: vi.fn(async () => []),
    getPageMarks: vi.fn(async () => null),
    cancelJob: vi.fn(),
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

describe("panel stored graph", () => {
  it("shows no empty copy while the scan reads the stored rows", async () => {
    const state = stateWith();
    const client = graphClient();
    const tabsWhileReading: string[] = [];
    client.graphPage = vi.fn(async () => {
      tabsWhileReading.push(renderScanTab(state, handlers).textContent ?? "");
      return GRAPH_PAGE;
    });
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    await scan.onScan();
    expect(tabsWhileReading).toHaveLength(1);
    expect(tabsWhileReading[0]).not.toContain(EMPTY_LINE);
  });

  it("loads the stored graph of the active page on open and queues no scan job", async () => {
    const state = stateWith();
    const client = graphClient();
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    await scan.loadStoredGraph();
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toEqual(GRAPH_PAGE);
    const tab = renderScanTab(state, handlers);
    expect(tab.textContent).toContain("Pregel");
    expect(tab.textContent).not.toContain(EMPTY_LINE);
  });

  it("shows the loading line while the stored graph is read on open", async () => {
    const state = stateWith();
    const client = graphClient();
    const drawn: string[] = [];
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {
        drawn.push(renderScanTab(state, handlers).textContent ?? "");
      },
      graph: { client: () => client },
    });
    await scan.loadStoredGraph();
    expect(drawn).toHaveLength(2);
    expect(drawn[0]).toContain(LOADING_LINE);
    expect(drawn[0]).not.toContain(EMPTY_LINE);
    expect(drawn[1]).not.toContain(LOADING_LINE);
  });

  it("draws the stored graph on open when the marks read fails", async () => {
    const state = stateWith();
    const client = graphClient();
    client.listConceptMarks = vi.fn(async () => {
      throw new Error("500");
    });
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    await scan.loadStoredGraph();
    expect(state.graph).toEqual(GRAPH_PAGE);
    expect(state.conceptStates).toBeUndefined();
    const tab = renderScanTab(state, handlers).textContent ?? "";
    expect(tab).toContain("Pregel");
    expect(tab).not.toContain(EMPTY_LINE);
  });

  it("a page with no stored concepts keeps the empty copy", async () => {
    const state = stateWith();
    const client = graphClient();
    client.graphPage = vi.fn(async () => {
      throw new Error("graph page not found");
    });
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    await scan.loadStoredGraph();
    expect(state.graph).toBeUndefined();
    expect(renderScanTab(state, handlers).textContent).toContain(EMPTY_LINE);
  });

  it("a read on open that finds no stored graph while a scan runs clears the loading line", async () => {
    const state = stateWith();
    const client = graphClient();
    client.graphPage = vi.fn(async () => {
      throw new Error("404");
    });
    const api = apiWith();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async (message: { type: string }) => {
            if (message.type === "panel:scanConcepts") await released;
            return api.runtime.sendMessage(message);
          },
        },
      },
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    const job = scan.onScan();
    await scan.loadStoredGraph();
    expect(state.graphLoading).toBe(false);
    expect(renderScanTab(state, handlers).textContent).not.toContain(
      LOADING_LINE,
    );
    release();
    await job;
    expect(state.graphLoading).toBe(false);
  });

  it("a stored read keeps a concept write accepted while it runs", async () => {
    const state = stateWith();
    const client = graphClient();
    let releaseMarks: () => void = () => {};
    const marksReleased = new Promise<void>((resolve) => {
      releaseMarks = resolve;
    });
    client.listConceptMarks = vi.fn(async () => {
      await marksReleased;
      return [];
    });
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    const stored = scan.loadStoredGraph();
    await vi.waitFor(() => {
      expect(client.listConceptMarks).toHaveBeenCalled();
    });
    recordConceptState(state, 7, "known");
    releaseMarks();
    await stored;
    expect(state.conceptStates?.get(7)).toBe("known");
  });

  it("a stored read that returns after a newer scan started changes nothing", async () => {
    const state = stateWith();
    const client = graphClient();
    let releaseStored: (page: GraphPageOut) => void = () => {};
    client.graphPage = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<GraphPageOut>((resolve) => {
            releaseStored = resolve;
          }),
      )
      .mockImplementation(async () => GRAPH_PAGE);
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    const stored = scan.loadStoredGraph();
    await scan.onScan();
    expect(state.graph).toEqual(GRAPH_PAGE);
    releaseStored(STALE_GRAPH_PAGE);
    await stored;
    expect(state.graph).toEqual(GRAPH_PAGE);
  });

  it("reads no stored answers on open while exam mode is on", async () => {
    const state = { ...stateWith(), examMode: true };
    const client = graphClient();
    const api = apiWith();
    const sendMessage = vi.fn(api.runtime.sendMessage);
    const scan = scanHandlers({
      api: { runtime: { sendMessage } },
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    await scan.loadStoredGraph();
    expect(sendMessage).not.toHaveBeenCalledWith({ type: "panel:scanPage" });
    expect(client.graphPage).not.toHaveBeenCalled();
    expect(state.graph).toBeUndefined();
    const tab = renderScanTab(state, handlers).textContent ?? "";
    expect(tab).not.toContain("Pregel");
    expect(tab).toContain(EMPTY_LINE);
  });

  it("applies no stored answers when exam mode turns on during the page-key read", async () => {
    const state = stateWith();
    const client = graphClient();
    const api = apiWith();
    let releasePageKey: () => void = () => {};
    const pageKeyGate = new Promise<void>((resolve) => {
      releasePageKey = resolve;
    });
    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === "panel:scanPage") {
        await pageKeyGate;
        return { ok: true as const, data: PAGE };
      }
      return api.runtime.sendMessage(message);
    });
    const draw = vi.fn();
    const scan = scanHandlers({
      api: { runtime: { sendMessage } },
      state,
      draw,
      graph: { client: () => client },
    });
    const stored = scan.loadStoredGraph();
    state.examMode = true;
    releasePageKey();
    await stored;
    expect(client.graphPage).not.toHaveBeenCalled();
    expect(state.graph).toBeUndefined();
    expect(state.graphLoading).not.toBe(true);
    expect(draw).not.toHaveBeenCalled();
  });

  it("clears the stored graph when exam mode turns on", async () => {
    const state = {
      ...stateWith(),
      graph: GRAPH_PAGE,
      graphTopics: GRAPH_TOPICS,
      examMode: false,
    };
    const wiring = examModeWiring({
      state,
      send: async <T>(): Promise<T> => {
        throw new Error("send is not used by loadExamMode");
      },
      sendMessage: async () => ({ ok: true as const, data: { session: "s" } }),
      listConceptAliases: async () => [],
      draw: () => {},
    });
    await wiring.loadExamMode();
    expect(state.examMode).toBe(true);
    expect(state.graph).toBeNull();
    expect(state.graphTopics).toBeNull();
  });

  it("reads no stored answers when the exam-mode state read fails with exam mode on", async () => {
    const state = { ...stateWith(), examMode: true };
    const client = graphClient();
    const wiring = examModeWiring({
      state,
      send: async <T>(): Promise<T> => {
        throw new Error("send is not used by loadExamMode");
      },
      sendMessage: async () => {
        throw new Error("Failed to fetch");
      },
      listConceptAliases: async () => [],
      draw: () => {},
    });
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    await wiring.loadExamMode();
    await scan.loadStoredGraph();
    expect(state.examMode).toBe(true);
    expect(client.graphPage).not.toHaveBeenCalled();
    expect(state.graph).toBeNull();
  });

  it("reads the stored graph again once the exam-mode state read succeeds with exam mode off", async () => {
    const state = { ...stateWith(), examMode: true };
    const client = graphClient();
    let stateReadFails = true;
    const wiring = examModeWiring({
      state,
      send: async <T>(): Promise<T> => {
        throw new Error("send is not used by loadExamMode");
      },
      sendMessage: async () => {
        if (stateReadFails) throw new Error("Failed to fetch");
        return { ok: true as const, data: null };
      },
      listConceptAliases: async () => [],
      draw: () => {},
    });
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    await wiring.loadExamMode();
    await scan.loadStoredGraph();
    expect(client.graphPage).not.toHaveBeenCalled();
    stateReadFails = false;
    await wiring.loadExamMode();
    expect(state.examMode).toBe(false);
    await scan.loadStoredGraph();
    expect(client.graphPage).toHaveBeenCalledWith(PAGE.pageKey);
    expect(state.graph).toEqual(GRAPH_PAGE);
  });

  it("reads no stored answers when the exam-mode state read fails on first open", async () => {
    const state = stateWith();
    const client = graphClient();
    const wiring = examModeWiring({
      state,
      send: async <T>(): Promise<T> => {
        throw new Error("send is not used by loadExamMode");
      },
      sendMessage: async () => {
        throw new Error("Failed to fetch");
      },
      listConceptAliases: async () => [],
      draw: () => {},
    });
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    expect(state.examMode).toBeUndefined();
    await wiring.loadExamMode();
    await scan.loadStoredGraph();
    expect(state.examReadFailed).toBe(true);
    expect(client.graphPage).not.toHaveBeenCalled();
    expect(state.graph).toBeNull();
  });

  it("clears a graph already drawn when the exam-mode state read fails with exam mode off", async () => {
    const state = stateWith();
    const client = graphClient();
    let stateReadFails = false;
    const wiring = examModeWiring({
      state,
      send: async <T>(): Promise<T> => {
        throw new Error("send is not used by loadExamMode");
      },
      sendMessage: async () => {
        if (stateReadFails) throw new Error("Failed to fetch");
        return { ok: true as const, data: null };
      },
      listConceptAliases: async () => [],
      draw: () => {},
    });
    const scan = scanHandlers({
      api: apiWith(),
      state,
      draw: () => {},
      graph: { client: () => client },
    });
    await wiring.loadExamMode();
    await scan.loadStoredGraph();
    expect(state.graph).toEqual(GRAPH_PAGE);
    stateReadFails = true;
    await wiring.loadExamMode();
    expect(state.examReadFailed).toBe(true);
    expect(state.graph).toBeNull();
    expect(state.graphTopics).toBeNull();
  });
});
