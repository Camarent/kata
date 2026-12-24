import { describe, expect, it, vi } from "vitest";
import {
  runConceptScan,
  type ConceptScanClient,
  type ConceptScanPage,
  type ScanChunkEvent,
} from "../src/conceptScan";
import type { JobStatus, ScanChunkHead, ScanClassification, ScanExtractInput } from "../src/coreClient";

const PAGE: ConceptScanPage = {
  pageKey: "https://ex.test/lesson",
  blocks: [
    { id: "b1", text: "The TCP handshake has three steps." },
    { id: "b2", text: "Call 555-0100." },
  ],
};
const OPTS = { pollMs: 0, maxWaitMs: 1000 };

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
  isNew: false,
  candidates: [{ topicId: 8, area: "Networking", topic: "Routing" }],
};

const EXTRACT_OUT = {
  areaId: 3,
  topicId: 7,
  blocks: [
    {
      blockId: 0,
      concepts: [
        {
          word: "handshake",
          conceptId: 40,
          label: "Three-way handshake",
          definition: "SYN, SYN-ACK, ACK",
          state: "new",
          candidates: [],
        },
        {
          word: "steps",
          conceptId: 41,
          label: "Steps",
          definition: "ignored by the user",
          state: "ignored",
          candidates: [],
        },
      ],
    },
    {
      blockId: 1,
      skipped: "not teachable",
      concepts: [],
    },
  ],
};
// One chunk's own output: the core echoes only the block id it was sent.
const EXTRACT_OUT_CHUNK0 = { ...EXTRACT_OUT, blocks: [EXTRACT_OUT.blocks[0]] };
const EXTRACT_OUT_CHUNK1 = { ...EXTRACT_OUT, blocks: [EXTRACT_OUT.blocks[1]] };

const done = (output: Record<string, unknown>): JobStatus => ({
  status: "done",
  topic: null,
  known: null,
  output,
});
const running: JobStatus = { status: "running", topic: null, known: null };
const failed: JobStatus = { status: "failed", topic: null, known: null };

interface FakeOptions {
  /** A cached classification, possibly partial: a missing field stands for the malformed value the test wants. */
  cached?: Partial<ScanClassification> | null;
  classifyJob?: JobStatus[];
  /** Status script of the extract jobs that carry each block id, in poll order; the last status repeats. */
  extractJobs?: Partial<Record<number, JobStatus[]>>;
  getClassificationError?: Error;
}

/** The status a script gives on its `n`-th poll; the last status repeats. */
const scriptStatus = (script: JobStatus[], n: number): JobStatus => script[Math.min(n, script.length - 1)] ?? failed;

/**
 * Fake core: the classify job is id 1. Each extract call gets a new job id, as the core does, so
 * several chunks can be in flight. A job of a block with a scripted status list answers with it;
 * any other job answers with the stored blocks of its own request.
 */
function fakeClient(opts: FakeOptions = {}) {
  const classifyScript = opts.classifyJob ?? [done(CLASSIFY_OUT)];
  const jobBlockIds = new Map<number, number[]>();
  const polls = new Map<string, number>();
  let nextExtractId = 2;
  const client = {
    getClassification: vi.fn(async (_pageKey: string) => {
      if (opts.getClassificationError) throw opts.getClassificationError;
      return opts.cached === undefined ? null : opts.cached;
    }),
    scanClassify: vi.fn(async (_pageKey: string, _chunks: ScanChunkHead[], _taxonomy: string) => 1),
    scanExtract: vi.fn(async (input: ScanExtractInput) => {
      const id = nextExtractId;
      nextExtractId += 1;
      jobBlockIds.set(id, input.blocks.map((block) => block.id));
      return id;
    }),
    jobStatus: vi.fn(async (id: number) => {
      if (id === 1) {
        const n = polls.get("classify") ?? 0;
        polls.set("classify", n + 1);
        return scriptStatus(classifyScript, n);
      }
      const blockIds = jobBlockIds.get(id) ?? [];
      const block = blockIds[0];
      const script = block === undefined ? undefined : opts.extractJobs?.[block];
      if (block !== undefined && script !== undefined) {
        const key = `block${block}`;
        const n = polls.get(key) ?? 0;
        polls.set(key, n + 1);
        return scriptStatus(script, n);
      }
      return done({ ...EXTRACT_OUT, blocks: EXTRACT_OUT.blocks.filter((item) => blockIds.includes(item.blockId)) });
    }),
  };
  return client;
}

const asClient = (c: ReturnType<typeof fakeClient>): ConceptScanClient => c as unknown as ConceptScanClient;

describe("runConceptScan", () => {
  it("carries each page block's heading onto its chunk blocks", async () => {
    const page: ConceptScanPage = {
      ...PAGE,
      blocks: PAGE.blocks.map((block, i) => (i === 0 ? { ...block, heading: "Transport" } : block)),
    };
    const client = fakeClient({ cached: CACHED });
    const out = await runConceptScan(asClient(client), page, OPTS);
    if ("error" in out) throw new Error(out.error);
    expect(out.blocks[0]?.heading).toBe("Transport");
    expect(out.blocks[1]?.heading).toBeUndefined();
  });

  it("uses a cached classification and skips the classify job", async () => {
    const client = fakeClient({ cached: CACHED });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    expect(client.scanClassify).not.toHaveBeenCalled();
    expect(client.scanExtract).toHaveBeenCalledTimes(2);
    expect(client.scanExtract.mock.calls[0][0]).toMatchObject({ areaId: 3, topicId: 7, area: "Networking", topic: "Transport" });
    expect(out).toMatchObject({ areaId: 3, topicId: 7, area: "Networking", topic: "Transport" });
  });

  it("classifies then extracts when there is no cached classification", async () => {
    const client = fakeClient({ cached: null });
    const out = await runConceptScan(asClient(client), PAGE, { ...OPTS, taxonomy: [{ area: "Networking", topic: "Transport" }] });
    expect(client.scanClassify).toHaveBeenCalledTimes(1);
    const [key, chunks, taxonomy] = client.scanClassify.mock.calls[0];
    expect(key).toBe(PAGE.pageKey);
    expect(chunks).toEqual([
      { id: 0, head: "The TCP handshake has three steps." },
      { id: 1, head: "Call 555-0100." },
    ]);
    expect(JSON.parse(taxonomy)).toEqual([{ area: "Networking", topic: "Transport" }]);
    expect(client.scanExtract.mock.calls[0][0]).toMatchObject({ areaId: 3, topicId: 7, area: "Networking", topic: "Transport" });
    expect(out).toMatchObject({ areaId: 3, topicId: 7, area: "Networking", topic: "Transport" });
  });

  it("returns the blocks of the extract job, with ignored concepts removed", async () => {
    const client = fakeClient({ cached: CACHED });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.blocks).toHaveLength(2);
    expect(out.blocks[0].concepts.map((c) => c.word)).toEqual(["handshake"]);
    expect(out.blocks[1]).toEqual({ blockId: "b2", skipped: "not teachable", concepts: [] });
  });

  it("keeps a candidates item with conceptId null", async () => {
    const extract = {
      areaId: 3,
      topicId: 7,
      blocks: [
        {
          blockId: 0,
          concepts: [
            { word: "sum", conceptId: null, label: "sum", definition: "", state: "new", candidates: [{ conceptId: 40, label: "Sum" }, { conceptId: 41, label: "Total" }] },
          ],
        },
      ],
    };
    const client = fakeClient({ cached: CACHED, extractJobs: { 0: [done(extract)] } });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.blocks[0].concepts).toHaveLength(1);
    expect(out.blocks[0].concepts[0].conceptId).toBeNull();
    expect(out.blocks[0].concepts[0].candidates).toHaveLength(2);
  });

  it("filters an item flagged ignored even when its state is not ignored", async () => {
    const extract = {
      areaId: 3,
      topicId: 7,
      blocks: [
        {
          blockId: 0,
          concepts: [{ word: "flag", conceptId: 5, label: "Flag", definition: "", state: "known", candidates: [], ignored: true }],
        },
      ],
    };
    const client = fakeClient({ cached: CACHED, extractJobs: { 0: [done(extract)] } });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.blocks[0].concepts).toEqual([]);
  });

  it("stops polling and returns an error when the signal is aborted mid-poll", async () => {
    const client = fakeClient({ cached: CACHED, extractJobs: { 0: [running] } });
    const controller = new AbortController();
    client.jobStatus.mockImplementation(async () => {
      controller.abort();
      return running;
    });
    const out = await runConceptScan(asClient(client), PAGE, { ...OPTS, signal: controller.signal });
    expect(out).toEqual({ error: "scan cancelled", cancelled: true });
    expect(client.jobStatus).toHaveBeenCalledTimes(1);
  });

  it("stops between chunks when the signal is aborted after a chunk is done", async () => {
    const client = fakeClient({ cached: CACHED });
    const controller = new AbortController();
    const out = await runConceptScan(asClient(client), PAGE, {
      ...OPTS,
      signal: controller.signal,
      onChunk: (e) => {
        if (e.chunkId === 0 && e.state === "done") controller.abort();
      },
    });
    expect(out).toEqual({ error: "scan cancelled", cancelled: true });
    // Chunk 1 was already in flight when chunk 0 finished, so both jobs were started.
    expect(client.scanExtract).toHaveBeenCalledTimes(2);
  });

  it("polls an extract job through running to its done output with pollMs 0", async () => {
    const client = fakeClient({
      cached: CACHED,
      extractJobs: { 0: [running, running, done(EXTRACT_OUT_CHUNK0)] },
    });
    const out = await runConceptScan(asClient(client), PAGE, { pollMs: 0, maxWaitMs: 60_000 });
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.chunks).toEqual([
      { chunkId: 0, state: "done" },
      { chunkId: 1, state: "done" },
    ]);
    expect(client.scanExtract).toHaveBeenCalledTimes(2);
  });

  it("marks a timed-out chunk failed with reason timed out, without a second job, and the scan goes on", async () => {
    const client = fakeClient({ cached: CACHED, extractJobs: { 0: [running] } });
    const out = await runConceptScan(asClient(client), PAGE, { pollMs: 0, maxWaitMs: 0 });
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.chunks).toEqual([
      { chunkId: 0, state: "failed", reason: "timed out" },
      { chunkId: 1, state: "done" },
    ]);
    expect(client.scanExtract).toHaveBeenCalledTimes(2);
  });

  it("fails a chunk whose output carries an unsent block id", async () => {
    const client = fakeClient({ cached: CACHED, extractJobs: { 0: [done({ ...EXTRACT_OUT, blocks: [EXTRACT_OUT.blocks[1]] })] } });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.chunks[0]).toEqual({ chunkId: 0, state: "failed", reason: "bad extraction block id" });
    expect(out.blocks.some((block) => block.blockId === "b1")).toBe(false);
  });

  it("does not queue a second job for a timed-out chunk: the chunk fails and the scan goes on", async () => {
    const client = fakeClient({ cached: CACHED, extractJobs: { 0: [running] } });
    const out = await runConceptScan(asClient(client), PAGE, { pollMs: 0, maxWaitMs: 0 });
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(client.scanExtract).toHaveBeenCalledTimes(2);
    expect(out.chunks.map((chunk) => chunk.state)).toEqual(["failed", "done"]);
  });

  it("sends a chunk-local extract job per picked chunk, in page order", async () => {
    const client = fakeClient({ cached: null, classifyJob: [done({ ...CLASSIFY_OUT, picks: [1] })] });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(client.scanExtract).toHaveBeenCalledTimes(1);
    expect(client.scanExtract.mock.calls[0][0]).toMatchObject({ pageKey: PAGE.pageKey });
    expect(client.scanExtract.mock.calls[0][0].blocks).toEqual([{ id: 1, text: "Call 555-0100.", blockHash: "b2" }]);
    expect(out.chunks).toEqual([
      { chunkId: 0, state: "skipped", reason: "not picked" },
      { chunkId: 1, state: "done" },
    ]);
  });

  it("skips a chunk the classifier never saw as not seen, not as not picked", async () => {
    const client = fakeClient({ cached: null, classifyJob: [done({ ...CLASSIFY_OUT, picks: [1], unseen: [0] })] });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(client.scanExtract).toHaveBeenCalledTimes(1);
    expect(out.chunks).toEqual([
      { chunkId: 0, state: "skipped", reason: "not seen by the classifier" },
      { chunkId: 1, state: "done" },
    ]);
  });

  it("runs every chunk of a cached page up to SCAN_CHUNK_CAP and skips the rest as over cap", async () => {
    const blocks = Array.from({ length: 22 }, (_, i) => ({ id: `c${i}`, text: `text ${i}` }));
    const client = fakeClient({ cached: CACHED });
    const out = await runConceptScan(asClient(client), { pageKey: PAGE.pageKey, blocks }, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(client.scanExtract).toHaveBeenCalledTimes(20);
    expect(out.chunks.slice(20)).toEqual([
      { chunkId: 20, state: "skipped", reason: "over cap" },
      { chunkId: 21, state: "skipped", reason: "over cap" },
    ]);
  });

  it("reports every chunk waiting first, then running and done in order", async () => {
    const events: string[] = [];
    const client = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(client), PAGE, { ...OPTS, onChunk: (e) => events.push(`${e.chunkId}:${e.state}`) });
    expect(events).toEqual(["0:waiting", "1:waiting", "0:running", "1:running", "0:done", "1:done"]);
  });

  it("carries the blocks of a done chunk in its event", async () => {
    const seen: { chunkId: number; blocks?: unknown }[] = [];
    const client = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(client), PAGE, { ...OPTS, onChunk: (e) => seen.push({ chunkId: e.chunkId, blocks: e.blocks }) });
    const doneEvent = seen.find((e) => e.chunkId === 0 && e.blocks !== undefined);
    expect(doneEvent?.blocks).toEqual([{ blockId: "b1", concepts: [expect.objectContaining({ word: "handshake" })] }]);
    // (the extract job answered with core blockId 0; the event maps it back to the page block id "b1")
  });

  it("keeps a failed chunk out of the result blocks", async () => {
    const client = fakeClient({ cached: CACHED, extractJobs: { 0: [failed], 1: [failed] } });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.blocks).toEqual([]);
    expect(out.chunks).toEqual([
      { chunkId: 0, state: "failed", reason: "job failed" },
      { chunkId: 1, state: "failed", reason: "job failed" },
    ]);
  });

  it("keeps only the done chunk's blocks in a mixed scan", async () => {
    const client = fakeClient({ cached: CACHED, extractJobs: { 0: [done(EXTRACT_OUT_CHUNK0)], 1: [failed] } });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.blocks.map((block) => block.blockId)).toEqual(["b1"]);
    expect(out.chunks.map((chunk) => chunk.state)).toEqual(["done", "failed"]);
  });

  it("keeps a chunk whose onChunk throws on done out of the result blocks", async () => {
    const client = fakeClient({ cached: CACHED });
    const out = await runConceptScan(asClient(client), PAGE, {
      ...OPTS,
      onChunk: (event) => {
        if (event.chunkId === 0 && event.state === "done") throw new Error("ui broke");
      },
    });
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.blocks.map((block) => block.blockId)).toEqual(["b2"]);
    expect(out.chunks[0]).toEqual({ chunkId: 0, state: "failed", reason: "ui broke" });
  });

  it("returns an error when the classify job failed, and never extracts", async () => {
    const client = fakeClient({ cached: null, classifyJob: [failed] });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    expect(out).toMatchObject({ error: "job failed", jobId: 1, time: expect.any(String) });
    expect(client.scanExtract).not.toHaveBeenCalled();
  });

  it("returns an error instead of throwing when a core call throws", async () => {
    const client = fakeClient({ getClassificationError: new Error("core down") });
    expect(await runConceptScan(asClient(client), PAGE, OPTS)).toEqual({ error: "core down" });
  });

  it("returns an error when a cached classification has no area id", async () => {
    const client = fakeClient({ cached: { ...CACHED, area_id: undefined } });
    expect(await runConceptScan(asClient(client), PAGE, OPTS)).toEqual({ error: "classification has no area id" });
    expect(client.scanExtract).not.toHaveBeenCalled();
  });

  it("reports the planned chunk count as total, never the page block count", async () => {
    const blocks = Array.from({ length: 16 }, (_unused, i) => ({ id: `b${i}`, text: `Block ${i}.` }));
    const page: ConceptScanPage = { pageKey: PAGE.pageKey, blocks };
    const client = fakeClient({ classifyJob: [done({ ...CLASSIFY_OUT, picks: [0, 5, 9] })] });
    const events: { index: number; state: string; total: number }[] = [];
    const out = await runConceptScan(asClient(client), page, {
      ...OPTS,
      onChunk: (event) => events.push({ index: event.index, state: event.state, total: event.total }),
    });
    if ("error" in out) throw new Error(out.error);
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((event) => event.total === 3)).toBe(true);
    expect(events.some((event) => event.total === 16)).toBe(false);
    expect(events.filter((event) => event.state === "waiting").map((event) => event.index)).toEqual([0, 5, 9]);
    expect(events.filter((event) => event.state === "skipped")).toHaveLength(13);
  });

  it("numbers the extracted chunks 1 to total by position, while index stays the page place", async () => {
    const blocks = Array.from({ length: 16 }, (_unused, i) => ({ id: `b${i}`, text: `Block ${i}.` }));
    const page: ConceptScanPage = { pageKey: PAGE.pageKey, blocks };
    const client = fakeClient({ classifyJob: [done({ ...CLASSIFY_OUT, picks: [0, 5, 9] })] });
    const events: { index: number; state: string; position?: number }[] = [];
    const out = await runConceptScan(asClient(client), page, {
      ...OPTS,
      onChunk: (event) => events.push({ index: event.index, state: event.state, position: event.position }),
    });
    if ("error" in out) throw new Error(out.error);
    expect(events.filter((event) => event.state === "waiting").map((event) => [event.index, event.position])).toEqual([
      [0, 1],
      [5, 2],
      [9, 3],
    ]);
    expect(events.filter((event) => event.state === "done").map((event) => event.position)).toEqual([1, 2, 3]);
    expect(events.filter((event) => event.state === "skipped").every((event) => event.position === undefined)).toBe(true);
  });
});

/** A client whose classify job is `classify`; the n-th extract job (ids 2, 3, ...) returns `extracts[n]`. */
function outputsClient(classify: Record<string, unknown>, extracts: Record<string, unknown>[]): ConceptScanClient {
  const outputs = new Map<number, Record<string, unknown>>([[1, classify]]);
  extracts.forEach((out, n) => outputs.set(n + 2, out));
  let lastId = 1;
  return {
    getClassification: async () => null,
    scanClassify: async () => 1,
    scanExtract: async () => {
      lastId += 1;
      return lastId;
    },
    jobStatus: async (id: number) => done(outputs.get(id) ?? {}),
    cancelJob: async () => undefined,
  };
}

const CLASSIFY_BASE = { areaId: 3, topicId: 7, area: "Networking", topic: "Transport", candidates: [] };
const TWO_BLOCKS: ConceptScanPage = {
  pageKey: "https://ex.test/lesson",
  blocks: [
    { id: "b1", text: "The TCP handshake has three steps." },
    { id: "b2", text: "Retransmission follows a timeout." },
  ],
};

describe("runConceptScan reads the core's classify and extract outputs", () => {
  it("ignores a candidate without a numeric topic id and the scan goes on", async () => {
    const classify = {
      ...CLASSIFY_BASE,
      candidates: [
        { topicId: "seven", area: "Networking", topic: "Transport" },
        { topicId: 9, area: "Networking", topic: "Routing" },
      ],
      picks: [0],
    };
    const out = await runConceptScan(outputsClient(classify, [EXTRACT_OUT_CHUNK0]), PAGE, OPTS);
    expect(out).toMatchObject({ topicId: 7, badLines: 0 });
    expect("error" in out).toBe(false);
  });

  it("reports a chunk the classifier never saw as not seen by the classifier", async () => {
    const classify = { ...CLASSIFY_BASE, picks: [0, 1], unseen: [1] };
    const out = await runConceptScan(outputsClient(classify, [EXTRACT_OUT_CHUNK0]), TWO_BLOCKS, OPTS);
    expect(out).toMatchObject({
      chunks: [
        { chunkId: 0, state: "done" },
        { chunkId: 1, state: "skipped", reason: "not seen by the classifier" },
      ],
    });
  });

  it("puts each extract output's bad_lines on its done event and sums them as badLines", async () => {
    const classify = { ...CLASSIFY_BASE, picks: [0, 1] };
    const events: ScanChunkEvent[] = [];
    const extracts = [
      { ...EXTRACT_OUT_CHUNK0, bad_lines: 1 },
      { ...EXTRACT_OUT_CHUNK1, bad_lines: 2 },
    ];
    const out = await runConceptScan(outputsClient(classify, extracts), TWO_BLOCKS, {
      ...OPTS,
      onChunk: (event) => events.push(event),
    });
    expect(events.filter((event) => event.state === "done").map((event) => event.badLines)).toEqual([1, 2]);
    expect(out).toMatchObject({ badLines: 3 });
  });
});
