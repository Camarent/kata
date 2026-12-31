import { describe, expect, it, vi } from "vitest";
import type { CoreClient, GraphPageOut, GraphTopicOut } from "../src/coreClient";
import type { PanelHandlers } from "../src/types";
import type { PanelState } from "../src/sidepanelState";
import type { ScanStateEntry, ScanStatePart, ScanStateStore } from "../src/scanStateStore";
import { createConceptScanner } from "../src/backgroundRescan";
import type { ChromeLike } from "../src/messages";
import type { StorageArea, TokenStore } from "../src/tokenStore";
import { createBackend } from "../src/backgroundBackend";
import { scanHandlers } from "../src/sidepanelScan";
import { renderScanTab } from "../src/sidepanelViews";

const session = { baseUrl: "http://localhost:8000" };

/** The active page's fields, with the stored part states of its restored scan. */
function pageWith(parts?: ScanStatePart[]) {
  return {
    pageKey: "https://ex.test/p",
    url: "https://ex.test/p",
    title: "Example",
    text: "Body text",
    secretBlocks: 0,
    ...(parts === undefined ? {} : { parts }),
  };
}

/** One part done and one failed: the restored strip must show the failed part with its Retry. */
const FAILED_PARTS: ScanStatePart[] = [
  { chunkId: 0, state: "done" },
  { chunkId: 1, state: "failed", code: "provider_down" },
];

const GRAPH_PAGE: GraphPageOut = {
  page_key: "https://ex.test/p",
  concepts: [],
  contexts: [],
  mentions: [],
  points: [],
};

const GRAPH_TOPICS: GraphTopicOut[] = [];

type GraphClient = Pick<
  CoreClient,
  "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks"
>;

function graphClient(): GraphClient {
  return {
    graphPage: vi.fn(async () => GRAPH_PAGE),
    graphTopics: vi.fn(async () => GRAPH_TOPICS),
    listConceptMarks: vi.fn(async () => []),
    getPageMarks: vi.fn(async () => null),
  };
}

type Reply = { ok: true; data?: unknown };

/** A panel api: panel:scanPage answers `page`; panel:scanRetryChunk answers a done chunk event. */
function apiWith(page: ReturnType<typeof pageWith>, retry: Reply = { ok: true, data: { chunkId: 1, state: "done" } }) {
  return {
    runtime: {
      sendMessage: vi.fn(async (message: { type: string }): Promise<Reply> => {
        if (message.type === "panel:scanPage") return { ok: true, data: page };
        if (message.type === "panel:scanRetryChunk") return retry;
        return { ok: true };
      }),
    },
  };
}

function stateWith(): PanelState {
  return { session, status: { kind: "idle" } };
}

const handlers = { onScan: vi.fn() } as unknown as PanelHandlers;

/** A stored scan state of the page with `parts`, and a store that records its writes. */
function storedScan(parts: ScanStatePart[]): { store: ScanStateStore; write: ReturnType<typeof vi.fn> } {
  const write = vi.fn(async () => undefined);
  return {
    store: {
      read: vi.fn(async (): Promise<ScanStateEntry> => ({ pageKey: "https://ex.test/p", target: null, startedByPerson: true, blockIds: [], parts, sentWithoutAsking: [] })),
      write,
      clear: vi.fn(async () => undefined),
    },
    write,
  };
}

/** A concept scanner over `scanState` with nothing watched. */
function scannerOver(scanState: ScanStateStore, clientFor: () => CoreClient) {
  return createConceptScanner({
    api: {} as unknown as ChromeLike,
    tokens: { loadSession: async () => ({}) } as unknown as TokenStore,
    clientFor,
    pollMs: 1,
    maxWaitMs: 1,
    scanState,
  });
}

describe("scanner part states", () => {
  it("scanPage carries the stored part states", async () => {
    const stored = storedScan(FAILED_PARTS);
    const clientFor = vi.fn();
    const scanner = scannerOver(stored.store, clientFor);
    expect(await scanner.partStatesOf("https://ex.test/p")).toEqual(FAILED_PARTS);
  });

  it("a stored part left running reads as failed", async () => {
    const stored = storedScan([
      { chunkId: 0, state: "running" },
      { chunkId: 1, state: "waiting" },
    ]);
    const scanner = scannerOver(stored.store, vi.fn());
    const parts = await scanner.partStatesOf("https://ex.test/p");
    expect(parts?.map((part) => part.state)).toEqual(["failed", "failed"]);
  });

  it("reading the part states sends no job", async () => {
    const stored = storedScan(FAILED_PARTS);
    const clientFor = vi.fn();
    const scanner = scannerOver(stored.store, clientFor);
    await scanner.partStatesOf("https://ex.test/p");
    expect(clientFor).not.toHaveBeenCalled();
    expect(stored.write).not.toHaveBeenCalled();
  });
});

describe("backend scanPage part wiring", () => {
  const PAGE_URL = "https://ex.test/p";
  const BLOCKS = [{ id: "b1", text: "Some body text." }];

  /** A browser whose active tab answers the scan message with `PAGE_URL` and one block. */
  function backendApi() {
    return {
      tabs: {
        query: vi.fn(async () => [{ id: 7, url: PAGE_URL }]),
        sendMessage: vi.fn(async () => ({ url: PAGE_URL, title: "Example", blocks: BLOCKS })),
      },
      runtime: {
        sendMessage: vi.fn(async () => undefined),
        getURL: (path: string) => `moz-extension://ext.test/${path}`,
      },
    } as unknown as ChromeLike;
  }

  /** An in-memory storage area holding `entry` under the scan-state key. */
  function areaWithScanState(entry: unknown): StorageArea {
    const items = new Map<string, unknown>([["scanState", [entry]]]);
    return {
      async get(key) {
        return items.has(key) ? { [key]: items.get(key) } : {};
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) items.set(key, value);
      },
      async remove(key) {
        items.delete(key);
      },
    };
  }

  it("scanPage carries the stored part states of the page", async () => {
    const backend = createBackend(
      backendApi(),
      areaWithScanState({
        pageKey: PAGE_URL,
        target: null,
        startedByPerson: true,
        blockIds: ["b1"],
        parts: FAILED_PARTS,
        sentWithoutAsking: [],
      }),
    );
    const page = await backend.scanPage();
    expect(page.pageKey).toBe(PAGE_URL);
    expect(page.parts).toEqual(FAILED_PARTS);
  });

  it("scanPage still answers the page when the stored state cannot be read", async () => {
    const area: StorageArea = {
      get: () => Promise.reject(new Error("storage down")),
      set: () => Promise.resolve(),
      remove: () => Promise.resolve(),
    };
    const backend = createBackend(backendApi(), area);
    const page = await backend.scanPage();
    expect(page.pageKey).toBe(PAGE_URL);
    expect(page.parts).toBeUndefined();
  });
});

describe("panel restored scan", () => {
  it("a restored failed part shows its Retry", async () => {
    const state = stateWith();
    const scan = scanHandlers({
      api: apiWith(pageWith(FAILED_PARTS)),
      state,
      draw: () => {},
      graph: { client: () => graphClient() },
    });
    await scan.loadStoredGraph();
    expect(renderScanTab(state, handlers).textContent).toContain("Retry");
  });

  it("a restored scan with no failed part shows no strip", async () => {
    const state = stateWith();
    const scan = scanHandlers({
      api: apiWith(pageWith([{ chunkId: 0, state: "done" }])),
      state,
      draw: () => {},
      graph: { client: () => graphClient() },
    });
    await scan.loadStoredGraph();
    expect(state.scan).toBeUndefined();
  });

  it.each([
    ["a malformed part", [{ chunkId: "1", state: "failed" }]],
    ["a part still running", [{ chunkId: 0, state: "running" }, { chunkId: 1, state: "failed" }]],
  ])("%s shows no strip", async (_name, parts) => {
    const state = stateWith();
    const scan = scanHandlers({
      api: apiWith(pageWith(parts as ScanStatePart[])),
      state,
      draw: () => {},
      graph: { client: () => graphClient() },
    });
    await scan.loadStoredGraph();
    expect(state.scan).toBeUndefined();
  });

  it("retry on a restored strip ends done", async () => {
    const state = stateWith();
    const scan = scanHandlers({
      api: apiWith(pageWith(FAILED_PARTS)),
      state,
      draw: () => {},
      graph: { client: () => graphClient() },
    });
    await scan.loadStoredGraph();
    await scan.onScanRetryChunk(1);
    expect(state.scan?.chunks.find((chunk) => chunk.chunkId === 1)?.state).toBe("done");
  });

  it("a new scan wins over a late restore", async () => {
    const state = stateWith();
    let answerPage: (reply: Reply) => void = () => undefined;
    const api = {
      runtime: {
        sendMessage: vi.fn(async (message: { type: string }): Promise<Reply> => {
          if (message.type === "panel:scanPage")
            return new Promise<Reply>((resolve) => {
              answerPage = resolve;
            });
          return { ok: true };
        }),
      },
    };
    const scan = scanHandlers({
      api,
      state,
      draw: () => {},
      graph: { client: () => graphClient() },
    });
    const restore = scan.loadStoredGraph();
    // A scan starts while the restore waits for the page: its strip stays.
    const running = { running: true, panelOwned: true, chunks: [{ chunkId: 5, state: "waiting" as const, total: 6 }] };
    state.scan = running;
    answerPage({ ok: true, data: pageWith(FAILED_PARTS) });
    await restore;
    expect(state.scan).toBe(running);
  });
});
