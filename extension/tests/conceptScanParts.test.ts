import { describe, expect, it } from "vitest";
import { extractConceptChunk, runConceptScan, type ChunkTarget, type ConceptScanClient, type ConceptScanPage } from "../src/conceptScan";
import type { JobStatus, ScanClassification, ScanExtractInput } from "../src/coreClient";
import { createConceptScanner } from "../src/backgroundRescan";
import { scanPageOf } from "./helpers/scanPageOf";
import { fakeCoreClient } from "./helpers/coreMocks";
import type { ChromeLike } from "../src/messages";
import type { TokenStore } from "../src/tokenStore";
import type { Session } from "../src/types";

const TARGET: ChunkTarget = { areaId: 3, topicId: 7, area: "Networking", topic: "Transport" };
const OPTS = { pollMs: 0, maxWaitMs: 1000 };
const CACHED: ScanClassification = { area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] };
const PAGE: ConceptScanPage = {
  pageKey: "https://ex.test/lesson",
  url: "https://ex.test/lesson",
  title: "Lesson 4",
  blocks: [{ id: "b1", text: "The TCP handshake has three steps." }],
};
const THREE_BLOCK_PAGE: ConceptScanPage = {
  ...PAGE,
  blocks: [
    { id: "b1", text: "The TCP handshake has three steps." },
    { id: "b2", text: "Call 555-0100." },
    { id: "b3", text: "Ports are 16 bits." },
  ],
};

/** A done extract job; `matchJobIds` is set as the core's `match_job_ids`, or left out when undefined. */
function doneExtract(index: number, matchJobIds?: number[]): JobStatus {
  const output: Record<string, unknown> = { blocks: [{ blockId: index, concepts: [] }] };
  if (matchJobIds !== undefined) output.match_job_ids = matchJobIds;
  return { status: "done", topic: null, known: null, output };
}

/** A failed extract job with a fatal code. */
const FATAL_FAILURE: JobStatus = { status: "failed", topic: null, known: null, output: { error: "no_credit" } };

interface Fake {
  client: ConceptScanClient;
  /** The inputs of the extract jobs, in queue order. */
  inputs: ScanExtractInput[];
  /** Job ids the scan cancelled, in cancel order. */
  cancelled: number[];
}

/**
 * A fake core with a cached classification. Extract job n (1-based, queue order) answers with `answer(n)`;
 * a cancelled job is recorded and ends as the scan expects.
 */
function fakeCore(answer: (jobId: number) => Promise<JobStatus> | JobStatus): Fake {
  const inputs: ScanExtractInput[] = [];
  const cancelled: number[] = [];
  const client: ConceptScanClient = {
    getClassification: async () => CACHED,
    scanClassify: async () => 0,
    scanExtract: async (input: ScanExtractInput) => {
      inputs.push(input);
      return inputs.length;
    },
    jobStatus: async (jobId: number) => answer(jobId),
    cancelJob: async (jobId: number) => {
      cancelled.push(jobId);
    },
  };
  return { client, inputs, cancelled };
}

describe("scan.extract payload carries the page and the part", () => {
  it("C1: each extract input has the page url, title and a part (index, total)", async () => {
    const fake = fakeCore((jobId) => doneExtract(jobId - 1));
    await runConceptScan(fake.client, PAGE, OPTS);
    expect(fake.inputs).toHaveLength(1);
    expect(fake.inputs[0]).toMatchObject({
      url: "https://ex.test/lesson",
      title: "Lesson 4",
      part: { index: 0, total: 1 },
    });
  });

  it("C2: part index is the 0-based place among the planned chunks, total their count; url and title come from the page", async () => {
    const fake = fakeCore((jobId) => doneExtract(jobId - 1));
    await runConceptScan(fake.client, THREE_BLOCK_PAGE, OPTS);
    expect(fake.inputs.map((input) => input.part)).toEqual([
      { index: 0, total: 3 },
      { index: 1, total: 3 },
      { index: 2, total: 3 },
    ]);
    expect(new Set(fake.inputs.map((input) => input.url))).toEqual(new Set(["https://ex.test/lesson"]));
    expect(new Set(fake.inputs.map((input) => input.title))).toEqual(new Set(["Lesson 4"]));
  });

  it("C3: a chunk extract sends the place it is given: its own part index and the scan's total", async () => {
    const fake = fakeCore(() => doneExtract(2));
    await extractConceptChunk(fake.client, TARGET, PAGE.pageKey, 2, THREE_BLOCK_PAGE.blocks[2], OPTS, undefined, {
      url: "https://ex.test/lesson",
      title: "Lesson 4",
      part: { index: 1, total: 3 },
    });
    expect(fake.inputs[0].part).toEqual({ index: 1, total: 3 });
    expect(fake.inputs[0].url).toBe("https://ex.test/lesson");
    expect(fake.inputs[0].title).toBe("Lesson 4");
  });
});

describe("match jobs of the extracts", () => {
  it("C4: a Stop cancels the match jobs of every finished extract, each once", async () => {
    const controller = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Job 1 finishes with two match jobs; job 2 waits for chunk 0 to report done, then the Stop comes on its poll.
    const fake = fakeCore(async (jobId) => {
      if (jobId === 1) return doneExtract(0, [101, 102]);
      await gate;
      controller.abort();
      return { status: "queued", topic: null, known: null };
    });
    const out = await runConceptScan(fake.client, { ...PAGE, blocks: THREE_BLOCK_PAGE.blocks.slice(0, 2) }, {
      ...OPTS,
      signal: controller.signal,
      onChunk: (event) => {
        if (event.state === "done") release();
      },
    });
    expect("error" in out && out.cancelled).toBe(true);
    expect([...fake.cancelled].sort((a, b) => a - b)).toEqual([2, 101, 102]);
    expect(fake.cancelled.filter((id) => id === 101)).toHaveLength(1);
    expect(fake.cancelled.filter((id) => id === 102)).toHaveLength(1);
  });

  it("C5: a fatal failure cancels the match jobs of the parts that finished", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Job 1 finishes with one match job; job 2 fails fatally once chunk 0 has reported done.
    const fake = fakeCore(async (jobId) => {
      if (jobId === 1) return doneExtract(0, [201]);
      await gate;
      return FATAL_FAILURE;
    });
    const out = await runConceptScan(fake.client, { ...PAGE, blocks: THREE_BLOCK_PAGE.blocks.slice(0, 2) }, {
      ...OPTS,
      onChunk: (event) => {
        if (event.state === "done") release();
      },
    });
    expect("error" in out).toBe(false);
    expect(fake.cancelled).toEqual([201]);
  });

  it("C6: a normal end cancels no match job; an output without match_job_ids counts as none", async () => {
    const fake = fakeCore((jobId) => (jobId === 1 ? doneExtract(0, [301]) : doneExtract(1)));
    const out = await runConceptScan(fake.client, { ...PAGE, blocks: THREE_BLOCK_PAGE.blocks.slice(0, 2) }, OPTS);
    expect("error" in out).toBe(false);
    expect(fake.cancelled).toEqual([]);
  });

  it("C4: a Stop that comes after the last chunk reported still cancels the match jobs kept", async () => {
    const controller = new AbortController();
    // Job 1 and job 2 both finish with match jobs; the Stop comes once the last chunk (index 1) reported done.
    const fake = fakeCore((jobId) => (jobId === 1 ? doneExtract(0, [501]) : doneExtract(1, [502])));
    const out = await runConceptScan(fake.client, { ...PAGE, blocks: THREE_BLOCK_PAGE.blocks.slice(0, 2) }, {
      ...OPTS,
      signal: controller.signal,
      onChunk: (event) => {
        if (event.state === "done" && event.index === 1) controller.abort();
      },
    });
    expect("error" in out).toBe(false);
    expect([...fake.cancelled].sort((a, b) => a - b)).toEqual([501, 502]);
  });
});

/** Answers an extract job with its input's blocks; `matchFor(jobId)` gives its match_job_ids, none when undefined. */
function echoOutput(input: ScanExtractInput, matchJobIds: number[] | undefined): Record<string, unknown> {
  const output: Record<string, unknown> = { blocks: input.blocks.map((block) => ({ blockId: block.id, concepts: [] })) };
  if (matchJobIds !== undefined) output.match_job_ids = matchJobIds;
  return output;
}

/**
 * A watched page of `blocks` on a fake tab, with a fake core that answers each extract job with its own input.
 * Extract job n (1-based, queue order) gets the match job ids `matchFor(n)`.
 */
function watchedScanner(blocks: ConceptScanPage["blocks"], matchFor: (jobId: number) => number[] | undefined = () => undefined) {
  const inputs: ScanExtractInput[] = [];
  const cancelled: number[] = [];
  const client = fakeCoreClient({
    getClassification: async () => CACHED,
    scanExtract: async (input: ScanExtractInput) => {
      inputs.push(input);
      return inputs.length;
    },
    jobStatus: async (jobId: number): Promise<JobStatus> => ({
      status: "done",
      topic: null,
      known: null,
      output: echoOutput(inputs[jobId - 1], matchFor(jobId)),
    }),
    cancelJob: async (jobId: number) => {
      cancelled.push(jobId);
    },
  });
  const api = {
    tabs: {
      query: async () => [{ id: WATCHED_TAB, url: PAGE.url }],
      sendMessage: async () => ({ url: PAGE.url, title: PAGE.title, blocks }),
    },
  } as unknown as ChromeLike;
  const scanner = createConceptScanner({
    api,
    tokens: {} as TokenStore,
    clientFor: () => client,
    pollMs: 0,
    maxWaitMs: 1000,
  });
  return { api, scanner, inputs, cancelled };
}

const SESSION = {} as Session;
const WATCHED_TAB = 7;

describe("a retry keeps its place and its match jobs", () => {
  it("C3: a retry of chunk 1 on a 3-chunk watched scan sends part index 1 of 3, with url and title", async () => {
    const { api, scanner, inputs } = watchedScanner(THREE_BLOCK_PAGE.blocks);
    try {
      const first = await scanPageOf(api, scanner, SESSION, WATCHED_TAB, PAGE.pageKey);
      if ("error" in first) throw new Error(first.error);
      scanner.startRescan(WATCHED_TAB, PAGE.pageKey, first);
      inputs.length = 0;
      const event = await scanner.retryChunk(SESSION, 1, () => () => undefined);
      expect(event).toMatchObject({ chunkId: 1, state: "done" });
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toMatchObject({
        url: "https://ex.test/lesson",
        title: "Lesson 4",
        part: { index: 1, total: 3 },
      });
    } finally {
      scanner.stopRescan();
    }
  });

  it("C4: a Stop cancels the match jobs a retry of the watched scan kept, each once", async () => {
    // The first scan's jobs (1 and 2) keep none; the retry (job 3) keeps match job 401.
    const { api, scanner, cancelled } = watchedScanner(THREE_BLOCK_PAGE.blocks.slice(0, 2), (jobId) => (jobId === 3 ? [401] : undefined));
    const first = await scanPageOf(api, scanner, SESSION, WATCHED_TAB, PAGE.pageKey);
    if ("error" in first) throw new Error(first.error);
    scanner.startRescan(WATCHED_TAB, PAGE.pageKey, first);
    const event = await scanner.retryChunk(SESSION, 1, () => () => undefined);
    expect(event).toMatchObject({ chunkId: 1, state: "done" });
    expect(cancelled).toEqual([]);
    scanner.stopRescan();
    expect(cancelled).toEqual([401]);
  });
});
