import { describe, expect, it, vi } from "vitest";
import type { ConceptScanResult, ScanChunkStatus } from "../src/conceptScan";
import type { GraphPageOut, GraphTopicOut, JobStatus } from "../src/coreClient";
import type { ScanGraphInput } from "../src/coreClientGraph";
import type { ScanProgressMessage } from "../src/messages";
import { applyScanProgress, scanHandlers } from "../src/sidepanelScan";
import type { PanelState } from "../src/sidepanelState";

/**
 * A fatal reason (a code the repeat call fails with again) stops the scan's graph read: no second read of the
 * page, and the panel state holds the fatal failure until a retry clears it.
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

const FAILED_JOB: JobStatus = {
  status: "failed",
  known: null,
  topic: null,
  output: { error: "no_credit", detail: [] },
};

const DONE_JOB: JobStatus = {
  status: "done",
  known: null,
  topic: null,
  output: { bad_lines: 0, match_job_ids: [] },
};

/** A graph client whose part jobs report `job()`; graph reads answer one page with no concepts. */
function graphClient(job: () => JobStatus) {
  let nextId = 100;
  return {
    scanGraph: vi.fn(async (_input: ScanGraphInput) => nextId++),
    jobStatus: vi.fn(async (_jobId: number) => job()),
    cancelJob: vi.fn(async (_jobId: number) => undefined),
    graphPage: vi.fn(async (_pageKey: string) => GRAPH_PAGE),
    graphTopics: vi.fn(async () => [] as GraphTopicOut[]),
  };
}

/** A panel api: scanConcepts answers `scanData()`, scanPage the page, scanRetryChunk `retryData`. */
function apiWith(scanData: () => unknown, retryData?: unknown, page = PAGE) {
  return {
    runtime: {
      sendMessage: async (message: { type: string }): Promise<{ ok: true; data?: unknown }> => {
        if (message.type === "panel:scanConcepts") return { ok: true, data: scanData() };
        if (message.type === "panel:scanPage") return { ok: true, data: page };
        if (message.type === "panel:scanRetryChunk") return { ok: true, data: retryData };
        return { ok: true };
      },
    },
  };
}

function idleState(): PanelState {
  return { session, status: { kind: "idle" } };
}

const OTHER_FAILED_JOB: JobStatus = { ...FAILED_JOB, output: { error: "model_error", detail: [] } };

/** A page of two graph parts: each paragraph fills most of one part. */
const TWO_PART_PAGE = { ...PAGE, text: `${"a".repeat(2000)}\n\n${"b".repeat(2000)}` };

/** A scan over two graph parts: job 100 (part 0) fails fatally, job 101 (part 1) does not; set `jobs` for retries. */
function twoPartScan(retryData?: unknown) {
  const jobs = new Map<number, JobStatus>([
    [100, FAILED_JOB],
    [101, OTHER_FAILED_JOB],
  ]);
  let nextId = 100;
  const client = {
    ...graphClient(() => DONE_JOB),
    scanGraph: vi.fn(async (_input: ScanGraphInput) => nextId++),
    jobStatus: vi.fn(async (jobId: number) => jobs.get(jobId) ?? DONE_JOB),
  };
  const state = idleState();
  const scan = scanHandlers({
    api: apiWith(() => resultWith([{ chunkId: 0, state: "done" }]), retryData, TWO_PART_PAGE),
    state,
    draw: () => {},
    graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
  });
  return { state, scan, jobs };
}

describe("a fatal chunk reason sets the scan's fatal failure", () => {
  it("a scan result whose chunk failed with a fatal code keeps that code as scanFatal", async () => {
    // Arrange: a panel scan whose result has one chunk failed with no_credit.
    const state = idleState();
    const client = graphClient(() => DONE_JOB);
    const scan = scanHandlers({
      api: apiWith(() => resultWith([{ chunkId: 0, state: "failed", code: "no_credit", detail: [] }])),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    // Act: the card runs the scan.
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

describe("a fatal reason queues no scan.graph job", () => {
  it("a scan with a done chunk and a fatal chunk queues no graph part", async () => {
    // Arrange: one chunk done, one failed with no_credit.
    const state = idleState();
    const client = graphClient(() => DONE_JOB);
    const scan = scanHandlers({
      api: apiWith(() =>
        resultWith([
          { chunkId: 0, state: "done" },
          { chunkId: 1, state: "failed", code: "no_credit", detail: [] },
        ]),
      ),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    // Act.
    await scan.onScan();
    // Assert: the graph read never ran, though a chunk is done.
    expect(client.scanGraph).not.toHaveBeenCalled();
  });
});

describe("a fatal graph part stops the read and reaches the panel state", () => {
  it("a graph part with a fatal code sets scanFatal, and the scan does not read as stopped", async () => {
    // Arrange: a done chunk; its graph part job fails with no_credit.
    const state = idleState();
    const client = graphClient(() => FAILED_JOB);
    const scan = scanHandlers({
      api: apiWith(() => resultWith([{ chunkId: 0, state: "done" }])),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    // Act.
    await scan.onScan();
    // Assert: the fatal failure is held, the part is listed failed, and Stop did not end the read.
    expect(state.scanFatal?.code).toBe("no_credit");
    expect(state.graphPartFailures).toHaveLength(1);
    expect(state.scan?.stopped).not.toBe(true);
    expect(state.lastJob).toEqual({ kind: "scan", outcome: "failed" });
  });
});

describe("a retry clears the fatal failure", () => {
  it("a new scan starts without the earlier fatal failure and reads its graph", async () => {
    // Arrange: a first scan that ended with a fatal chunk.
    const state = idleState();
    const client = graphClient(() => DONE_JOB);
    let scanData: unknown = resultWith([{ chunkId: 0, state: "failed", code: "no_credit", detail: [] }]);
    const scan = scanHandlers({
      api: apiWith(() => scanData),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    await scan.onScan();
    expect(state.scanFatal?.code).toBe("no_credit");
    // Act: a second scan finds a done chunk only.
    scanData = resultWith([{ chunkId: 0, state: "done" }]);
    await scan.onScan();
    // Assert: the fatal failure is gone and the second scan's graph read ran once.
    expect(state.scanFatal).toBeUndefined();
    expect(client.scanGraph).toHaveBeenCalledTimes(1);
  });

  it("a graph part retry that ends done clears scanFatal", async () => {
    // Arrange: a done chunk; its graph part fails with no_credit, so scanFatal is set.
    const state = idleState();
    let job: JobStatus = FAILED_JOB;
    const client = graphClient(() => job);
    const scan = scanHandlers({
      api: apiWith(() => resultWith([{ chunkId: 0, state: "done" }])),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    await scan.onScan();
    expect(state.scanFatal?.code).toBe("no_credit");
    // Act: the part is retried and its job now finishes.
    job = DONE_JOB;
    await scan.onGraphPartRetry(0);
    // Assert: no failed part and no fatal failure are left.
    expect(state.graphPartFailures).toBeUndefined();
    expect(state.scanFatal).toBeUndefined();
  });

  it("a done retry of the only fatal part clears scanFatal while a non-fatal part stays failed", async () => {
    // Arrange: two graph parts; job 100 fails with no_credit, job 101 with a non-fatal code.
    const { state, scan, jobs } = twoPartScan();
    await scan.onScan();
    expect(state.graphPartFailures).toHaveLength(2);
    // Act: the fatal part is retried and its job (102) finishes.
    jobs.set(102, DONE_JOB);
    await scan.onGraphPartRetry(0);
    // Assert: the other part is still failed, and no fatal failure is held.
    expect(state.graphPartFailures).toHaveLength(1);
    expect(state.scanFatal).toBeUndefined();
  });

  it("a fatal part retry that fails with a non-fatal code clears scanFatal", async () => {
    // Arrange: part 0 fails with no_credit, part 1 with a non-fatal code: scanFatal is set.
    const { state, scan, jobs } = twoPartScan();
    await scan.onScan();
    expect(state.scanFatal?.code).toBe("no_credit");
    // Act: the fatal part is retried and its job (102) fails with a non-fatal code.
    jobs.set(102, OTHER_FAILED_JOB);
    await scan.onGraphPartRetry(0);
    // Assert: no fatal part is left, so no fatal failure is held.
    expect(state.scanFatal).toBeUndefined();
    expect(state.graphPartFailures).toHaveLength(2);
  });

  it("a part retry that fails with a fatal code sets scanFatal again", async () => {
    // Arrange: the fatal part's retry ended done, so no fatal failure is held.
    const { state, scan, jobs } = twoPartScan();
    await scan.onScan();
    jobs.set(102, DONE_JOB);
    await scan.onGraphPartRetry(0);
    // Act: the other part is retried and its job (103) fails with no_credit.
    jobs.set(103, FAILED_JOB);
    await scan.onGraphPartRetry(1);
    // Assert.
    expect(state.scanFatal?.code).toBe("no_credit");
  });

  it("a chunk retry clears scanFatal when only non-fatal graph parts are left failed", async () => {
    // Arrange: the scan result carries a fatal failed chunk, so scanFatal is set and no graph read runs.
    const state = idleState();
    const jobs = new Map<number, JobStatus>([
      [100, OTHER_FAILED_JOB],
      [101, OTHER_FAILED_JOB],
    ]);
    let nextId = 100;
    const client = {
      ...graphClient(() => DONE_JOB),
      scanGraph: vi.fn(async (_input: ScanGraphInput) => nextId++),
      jobStatus: vi.fn(async (jobId: number) => jobs.get(jobId) ?? DONE_JOB),
    };
    const scan = scanHandlers({
      api: apiWith(
        () => resultWith([{ chunkId: 0, state: "failed", code: "no_credit", detail: [] }]),
        { chunkId: 0, state: "done", index: 1, total: 1 },
        TWO_PART_PAGE,
      ),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    await scan.onScan();
    expect(state.scanFatal?.code).toBe("no_credit");
    expect(client.scanGraph).not.toHaveBeenCalled();
    // Act: the fatal chunk is retried and comes back done; the skipped graph read then runs, both parts fail non-fatally.
    await scan.onScanRetryChunk(0);
    // Assert: both graph parts are failed and no fatal failure is held.
    expect(state.graphPartFailures).toHaveLength(2);
    expect(state.scanFatal).toBeUndefined();
  });

  it("a chunk retry that ends done clears the fatal chunk failure and runs the skipped graph read once", async () => {
    // Arrange: a chunk failed with no_credit, so the scan's graph read is skipped.
    const state = idleState();
    const client = graphClient(() => DONE_JOB);
    const scan = scanHandlers({
      api: apiWith(
        () => resultWith([{ chunkId: 0, state: "failed", code: "no_credit", detail: [] }]),
        { chunkId: 0, state: "done", index: 1, total: 1 },
      ),
      state,
      draw: () => {},
      graph: { client: () => client, pollMs: 0, maxWaitMs: 1000 },
    });
    await scan.onScan();
    expect(client.scanGraph).not.toHaveBeenCalled();
    // Act: the chunk is retried and comes back done.
    await scan.onScanRetryChunk(0);
    // Assert: the fatal failure is cleared and the skipped graph read ran once.
    expect(state.scanFatal).toBeUndefined();
    expect(client.scanGraph).toHaveBeenCalledTimes(1);
  });
});
