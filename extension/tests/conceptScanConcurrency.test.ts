import { describe, expect, it } from "vitest";
import {
  runConceptScan,
  SCAN_EXTRACT_WINDOW,
  type ConceptScanClient,
  type ConceptScanPage,
  type ScanChunkEvent,
} from "../src/conceptScan";
import type { JobStatus, ScanClassification, ScanExtractInput } from "../src/coreClient";

const BLOCK_COUNT = 10;
const PAGE: ConceptScanPage = {
  pageKey: "https://ex.test/long",
  blocks: Array.from({ length: BLOCK_COUNT }, (_, i) => ({ id: `b${i}`, text: `Block ${i} text.` })),
};
const OPTS = { pollMs: 0, maxWaitMs: 1000 };

const CACHED: ScanClassification = {
  area_id: 3,
  topic_id: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};

const done = (output: Record<string, unknown>): JobStatus => ({ status: "done", topic: null, known: null, output });
const running: JobStatus = { status: "running", topic: null, known: null };
const failed: JobStatus = { status: "failed", topic: null, known: null };

interface FakeJob {
  index: number;
  /** Polls left before the job reports its status; block 0 takes the most, so jobs finish out of order. */
  pollsLeft: number;
}

/**
 * Fake core whose extract jobs finish in reverse page order. `open` counts jobs started and not yet
 * finished; `starts` lists the chunk index of each started job, in start order.
 */
function outOfOrderClient(failBlock?: number) {
  const jobs = new Map<number, FakeJob>();
  let nextId = 1;
  let open = 0;
  let maxOpen = 0;
  const starts: number[] = [];
  const client = {
    getClassification: async (_pageKey: string) => CACHED,
    scanClassify: async (_pageKey: string, _chunks: unknown, _taxonomy: string) => {
      throw new Error("classify job not expected: the page has a cached classification");
    },
    scanExtract: async (input: ScanExtractInput) => {
      const index = input.blocks.map((block) => block.id)[0] ?? -1;
      const id = nextId;
      nextId += 1;
      jobs.set(id, { index, pollsLeft: BLOCK_COUNT - index });
      open += 1;
      maxOpen = Math.max(maxOpen, open);
      starts.push(index);
      return id;
    },
    jobStatus: async (id: number): Promise<JobStatus> => {
      const job = jobs.get(id);
      if (!job) throw new Error(`unknown job ${id}`);
      job.pollsLeft -= 1;
      if (job.pollsLeft > 0) return running;
      open -= 1;
      if (job.index === failBlock) return failed;
      return done({ areaId: 3, topicId: 7, blocks: [{ blockId: job.index, concepts: [] }] });
    },
  };
  return { client, starts, maxOpen: () => maxOpen };
}

const asClient = (c: ReturnType<typeof outOfOrderClient>["client"]): ConceptScanClient =>
  c as unknown as ConceptScanClient;

describe("runConceptScan with several extract jobs in flight", () => {
  it("returns the blocks in page order when the jobs finish out of order", async () => {
    const { client } = outOfOrderClient();
    const doneOrder: number[] = [];
    const onChunk = (event: ScanChunkEvent): void => {
      if (event.state === "done") doneOrder.push(event.index);
    };
    const out = await runConceptScan(asClient(client), PAGE, { ...OPTS, onChunk });
    if ("error" in out) throw new Error(out.error);
    expect(out.blocks.map((block) => block.blockId)).toEqual(PAGE.blocks.map((block) => block.id));
    expect(doneOrder).toEqual([...Array(BLOCK_COUNT).keys()]);
  });

  it("keeps at most SCAN_EXTRACT_WINDOW extract jobs open at once", async () => {
    const fake = outOfOrderClient();
    const out = await runConceptScan(asClient(fake.client), PAGE, OPTS);
    if ("error" in out) throw new Error(out.error);
    expect(SCAN_EXTRACT_WINDOW).toBe(4);
    expect(fake.maxOpen()).toBe(SCAN_EXTRACT_WINDOW);
    expect(fake.starts).toHaveLength(BLOCK_COUNT);
  });

  it("marks a failed chunk failed and lets the other chunks finish", async () => {
    const { client } = outOfOrderClient(3);
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if ("error" in out) throw new Error(out.error);
    expect(out.chunks.filter((chunk) => chunk.state === "done")).toHaveLength(BLOCK_COUNT - 1);
    expect(out.chunks[3]?.state).toBe("failed");
    expect(out.blocks).toHaveLength(BLOCK_COUNT - 1);
  });

  it("starts no new chunk after an abort and ends with an error", async () => {
    const fake = outOfOrderClient();
    const controller = new AbortController();
    let startedAtAbort = -1;
    const onChunk = (event: ScanChunkEvent): void => {
      if (event.state !== "done" || startedAtAbort !== -1) return;
      startedAtAbort = fake.starts.length;
      controller.abort();
    };
    const out = await runConceptScan(asClient(fake.client), PAGE, { ...OPTS, signal: controller.signal, onChunk });
    expect(out).toMatchObject({ error: "scan cancelled" });
    expect(startedAtAbort).toBeGreaterThan(0);
    expect(fake.starts).toHaveLength(startedAtAbort);
  });
});
