import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCAN_JOB_MAX_WAIT_MS } from "../src/config";
import { runConceptScan, type ConceptScanClient, type ConceptScanPage } from "../src/conceptScan";
import type { JobStatus, ScanClassification, ScanExtractInput } from "../src/coreClient";

const PAGE: ConceptScanPage = {
  pageKey: "https://ex.test/lesson",
  blocks: [{ id: "b1", text: "The TCP handshake has three steps." }],
};
const POLL_MS = 1000;
const CLASSIFY_JOB = 1;
const EXTRACT_JOB = 2;

const CACHED: ScanClassification = {
  area_id: 3,
  topic_id: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};

const CLASSIFY_OUT = {
  areaId: 3,
  topicId: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
  isNew: false,
  picks: [0],
};
const EXTRACT_OUT = { areaId: 3, topicId: 7, blocks: [{ blockId: 0, concepts: [] }] };

/** A job that reports running for `runMs` after it is queued, then done with `output`. */
function timedJob(startedAt: number, runMs: number, output: Record<string, unknown>): JobStatus {
  return Date.now() - startedAt >= runMs
    ? { status: "done", topic: null, known: null, output }
    : { status: "running", topic: null, known: null };
}

interface WaitOptions {
  /** How long the classify job runs; omitted when the page has a cached classification. */
  classifyMs?: number;
  /** How long the extract job runs; `Infinity` leaves it running for good. */
  extractMs: number;
}

/** Fake core on the fake clock: each job reports done once its run time has passed on that clock. */
function fakeClient(opts: WaitOptions) {
  const extractCalls: ScanExtractInput[] = [];
  const startedAt = new Map<number, number>();
  const client = {
    getClassification: vi.fn(async (_pageKey: string) => (opts.classifyMs === undefined ? CACHED : null)),
    scanClassify: vi.fn(async (_pageKey: string, _chunks: unknown, _taxonomy: string) => {
      startedAt.set(CLASSIFY_JOB, Date.now());
      return CLASSIFY_JOB;
    }),
    scanExtract: vi.fn(async (input: ScanExtractInput) => {
      extractCalls.push(input);
      startedAt.set(EXTRACT_JOB, Date.now());
      return EXTRACT_JOB;
    }),
    jobStatus: vi.fn(async (id: number): Promise<JobStatus> => {
      const start = startedAt.get(id) ?? Date.now();
      if (id === CLASSIFY_JOB) return timedJob(start, opts.classifyMs ?? 0, CLASSIFY_OUT);
      return timedJob(start, opts.extractMs, EXTRACT_OUT);
    }),
  };
  return { client, extractCalls };
}

const asClient = (c: ReturnType<typeof fakeClient>["client"]): ConceptScanClient => c as unknown as ConceptScanClient;

describe("concept scan waits for a slow job", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a 45 s extract job is waited for: one extract call, chunk done", async () => {
    const { client, extractCalls } = fakeClient({ extractMs: 45_000 });
    const scan = runConceptScan(asClient(client), PAGE, { pollMs: POLL_MS, maxWaitMs: SCAN_JOB_MAX_WAIT_MS });
    await vi.advanceTimersByTimeAsync(50_000);
    const out = await scan;
    if (!("chunks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(extractCalls).toHaveLength(1);
    expect(out.chunks).toEqual([{ chunkId: 0, state: "done" }]);
  });

  it("a 45 s classify job is waited for: one classify call, one extract call, chunk done", async () => {
    const { client, extractCalls } = fakeClient({ classifyMs: 45_000, extractMs: 0 });
    const scan = runConceptScan(asClient(client), PAGE, { pollMs: POLL_MS, maxWaitMs: SCAN_JOB_MAX_WAIT_MS });
    await vi.advanceTimersByTimeAsync(50_000);
    const out = await scan;
    if (!("chunks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(client.scanClassify).toHaveBeenCalledTimes(1);
    expect(extractCalls).toHaveLength(1);
    expect(out.chunks).toEqual([{ chunkId: 0, state: "done" }]);
  });

  it("a job still running at SCAN_JOB_MAX_WAIT_MS fails its chunk with one extract call", async () => {
    const { client, extractCalls } = fakeClient({ extractMs: Infinity });
    const scan = runConceptScan(asClient(client), PAGE, { pollMs: POLL_MS, maxWaitMs: SCAN_JOB_MAX_WAIT_MS });
    await vi.advanceTimersByTimeAsync(SCAN_JOB_MAX_WAIT_MS + 5_000);
    const out = await scan;
    if (!("chunks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.chunks).toEqual([{ chunkId: 0, state: "failed", reason: "timed out" }]);
    expect(extractCalls).toHaveLength(1);
  });
});
