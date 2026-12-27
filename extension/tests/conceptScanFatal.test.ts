import { describe, expect, it } from "vitest";
import { runConceptScan, SCAN_EXTRACT_WINDOW, type ConceptScanClient, type ConceptScanPage } from "../src/conceptScan";
import type { JobStatus, ScanClassification } from "../src/coreClient";
import { isFatalReason } from "../src/fatalReason";

const CACHED: ScanClassification = {
  area_id: 3,
  topic_id: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};
const OPTS = { pollMs: 1, maxWaitMs: 1000 };

/** A page of `count` blocks; block `i` is chunk `i`, and its extract job is queued `i + 1`th (job ids from 1). */
function pageOf(count: number): ConceptScanPage {
  return {
    pageKey: "https://ex.test/lesson",
    blocks: Array.from({ length: count }, (_, index) => ({ id: `b${index}`, text: `Block ${index} has a fact.` })),
  };
}

const RUNNING: JobStatus = { status: "running", topic: null, known: null };
const ENDED_WITHOUT_CODE: JobStatus = { status: "failed", topic: null, known: null };

/** The extract job of chunk `index` finished with one concept-less block. */
function doneChunk(index: number): JobStatus {
  return { status: "done", topic: null, known: null, output: { blocks: [{ blockId: index, concepts: [] }] } };
}

/** An extract job that failed with `code` and one provider outcome. */
function failedChunk(code: string): JobStatus {
  return {
    status: "failed",
    topic: null,
    known: null,
    output: { error: code, detail: [{ provider: "ollama", outcome: "timeout" }] },
  };
}

interface FakeCore {
  client: ConceptScanClient;
  /** Job ids of the extract jobs queued, in queue order. */
  queued: number[];
  /** Job ids the scan cancelled, in cancel order. */
  cancelled: number[];
}

/**
 * A fake core with a cached classification. The extract job of chunk `i` ends as `ends[i]` says; a job
 * with no entry runs until it is cancelled, and a cancelled job ends failed with no code.
 */
function fakeCore(ends: Partial<Record<number, JobStatus>>): FakeCore {
  const chunkOf = new Map<number, number | undefined>();
  const queued: number[] = [];
  const cancelled: number[] = [];
  const client: ConceptScanClient = {
    getClassification: async () => CACHED,
    scanClassify: async () => 0,
    scanExtract: async (input) => {
      const jobId = queued.length + 1;
      queued.push(jobId);
      chunkOf.set(jobId, input.blocks[0]?.id);
      return jobId;
    },
    jobStatus: async (jobId) => {
      if (cancelled.includes(jobId)) return ENDED_WITHOUT_CODE;
      const chunk = chunkOf.get(jobId);
      return (chunk === undefined ? undefined : ends[chunk]) ?? RUNNING;
    },
    cancelJob: async (jobId) => {
      cancelled.push(jobId);
    },
  };
  return { client, queued, cancelled };
}

describe("isFatalReason", () => {
  it("is true for the codes a repeat call gets again", () => {
    const fatal = ["no_credit", "key_rejected", "model_not_found", "permission_missing", "no_cloud_key", "no_engine"];
    expect(fatal.every((code) => isFatalReason(code))).toBe(true);
  });

  it("is false for the codes a repeat call can pass, and for no code", () => {
    const notFatal = ["too_large", "secret_blocked", "offline", "relay_timeout", "cloud_error", "all_failed", undefined];
    expect(notFatal.some((code) => isFatalReason(code))).toBe(false);
  });
});

describe("runConceptScan stops on a fatal extract failure", () => {
  it("queues no extract job after a fatal failure, while an earlier part still runs", async () => {
    const core = fakeCore({ 1: failedChunk("no_credit") });
    await runConceptScan(core.client, pageOf(SCAN_EXTRACT_WINDOW + 2), OPTS);
    expect(core.queued).toHaveLength(SCAN_EXTRACT_WINDOW);
  });

  it("cancels each extract job still open at the fatal failure, once", async () => {
    const core = fakeCore({ 1: failedChunk("no_credit") });
    await runConceptScan(core.client, pageOf(SCAN_EXTRACT_WINDOW + 2), OPTS);
    // Jobs 1, 3 and 4 are chunks 0, 2 and 3, still open; job 2 (chunk 1) ended with its own failure.
    expect([...core.cancelled].sort((a, b) => a - b)).toEqual([1, 3, 4]);
  });

  it("returns a result: a finished chunk keeps its blocks, every other chunk ends failed with the fatal code", async () => {
    const page = pageOf(SCAN_EXTRACT_WINDOW + 2);
    const core = fakeCore({ 0: doneChunk(0), 1: failedChunk("no_credit") });
    const out = await runConceptScan(core.client, page, OPTS);
    if ("error" in out) throw new Error(out.error);
    expect(out.blocks.map((block) => block.blockId)).toEqual(["b0"]);
    expect(out.chunks.map((chunk) => [chunk.chunkId, chunk.state, chunk.code])).toEqual([
      [0, "done", undefined],
      [1, "failed", "no_credit"],
      [2, "failed", "no_credit"],
      [3, "failed", "no_credit"],
      [4, "failed", "no_credit"],
      [5, "failed", "no_credit"],
    ]);
    expect(out.chunks[5]).toMatchObject({ detail: [{ provider: "ollama", outcome: "timeout" }] });
  });

  it("a part that failed with its own code before the fatal failure keeps that code", async () => {
    // Chunk 0 still runs at the fatal failure; chunk 2 failed too_large; chunk 1 failed no_credit.
    const core = fakeCore({ 1: failedChunk("no_credit"), 2: failedChunk("too_large") });
    const out = await runConceptScan(core.client, pageOf(SCAN_EXTRACT_WINDOW), OPTS);
    if ("error" in out) throw new Error(out.error);
    expect(out.chunks.map((chunk) => [chunk.chunkId, chunk.state, chunk.code])).toEqual([
      [0, "failed", "no_credit"],
      [1, "failed", "no_credit"],
      [2, "failed", "too_large"],
      [3, "failed", "no_credit"],
    ]);
  });

  it("a Stop while the open jobs settle returns cancelled, not the fatal result", async () => {
    const core = fakeCore({ 0: failedChunk("no_credit") });
    const stop = new AbortController();
    const client: ConceptScanClient = {
      ...core.client,
      cancelJob: async (jobId) => {
        stop.abort();
        await core.client.cancelJob(jobId);
      },
    };
    const out = await runConceptScan(client, pageOf(SCAN_EXTRACT_WINDOW), { ...OPTS, signal: stop.signal });
    expect(out).toMatchObject({ cancelled: true });
    expect("error" in out).toBe(true);
  });

  it("a too_large or relay_timeout failure does not stop the scan", async () => {
    const core = fakeCore({ 0: failedChunk("too_large"), 1: failedChunk("relay_timeout"), 2: doneChunk(2) });
    const out = await runConceptScan(core.client, pageOf(3), OPTS);
    if ("error" in out) throw new Error(out.error);
    expect(core.queued).toHaveLength(3);
    expect(out.chunks.map((chunk) => chunk.state)).toEqual(["failed", "failed", "done"]);
  });

  it("a fatal classify failure returns the error with its code and queues no extract job", async () => {
    let extracts = 0;
    const client: ConceptScanClient = {
      getClassification: async () => null,
      scanClassify: async () => 1,
      scanExtract: async () => {
        extracts += 1;
        return 2;
      },
      jobStatus: async () => failedChunk("no_credit"),
      cancelJob: async () => undefined,
    };
    const out = await runConceptScan(client, pageOf(2), OPTS);
    expect(out).toMatchObject({ code: "no_credit" });
    expect("error" in out).toBe(true);
    expect(extracts).toBe(0);
  });
});
