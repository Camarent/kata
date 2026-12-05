import { describe, expect, it, vi } from "vitest";
import { runConceptScan, type ConceptScanClient, type ConceptScanPage } from "../src/conceptScan";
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
  areaId: 3,
  topicId: 7,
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
  cached?: ScanClassification | null;
  classifyJob?: JobStatus[];
  extractJob?: JobStatus[];
  getClassificationError?: Error;
}

/**
 * Fake core: `classify` and `extract` jobs have their own status scripts; the last status repeats.
 * Job ids: 1 for classify, 2 for extract.
 */
function fakeClient(opts: FakeOptions = {}) {
  const scripts: Record<number, JobStatus[]> = {
    1: opts.classifyJob ?? [done(CLASSIFY_OUT)],
    2: opts.extractJob ?? [done(EXTRACT_OUT)],
  };
  const polls = new Map<number, number>();
  // Without a scripted extract job, the extract answers with the blocks of the last request only.
  let lastBlockIds: number[] = [];
  const client = {
    getClassification: vi.fn(async (_pageKey: string) => {
      if (opts.getClassificationError) throw opts.getClassificationError;
      return opts.cached === undefined ? null : opts.cached;
    }),
    scanClassify: vi.fn(async (_pageKey: string, _chunks: ScanChunkHead[], _taxonomy: string) => 1),
    scanExtract: vi.fn(async (input: ScanExtractInput) => {
      lastBlockIds = input.blocks.map((block) => block.id);
      return 2;
    }),
    jobStatus: vi.fn(async (id: number) => {
      const n = polls.get(id) ?? 0;
      polls.set(id, n + 1);
      if (id === 2 && opts.extractJob === undefined) {
        return done({ ...EXTRACT_OUT, blocks: EXTRACT_OUT.blocks.filter((block) => lastBlockIds.includes(block.blockId)) });
      }
      const script = scripts[id];
      return script[Math.min(n, script.length - 1)];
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
    const client = fakeClient({ cached: CACHED, extractJob: [done(extract)] });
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
    const client = fakeClient({ cached: CACHED, extractJob: [done(extract)] });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.blocks[0].concepts).toEqual([]);
  });

  it("stops polling and returns an error when the signal is aborted mid-poll", async () => {
    const client = fakeClient({ cached: CACHED, extractJob: [running] });
    const controller = new AbortController();
    client.jobStatus.mockImplementation(async () => {
      controller.abort();
      return running;
    });
    const out = await runConceptScan(asClient(client), PAGE, { ...OPTS, signal: controller.signal });
    expect(out).toEqual({ error: "scan cancelled" });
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
    expect(out).toEqual({ error: "scan cancelled" });
    expect(client.scanExtract).toHaveBeenCalledTimes(1);
  });

  it("marks a chunk failed with reason timed out after a second timeout, and the scan goes on", async () => {
    const client = fakeClient({ cached: CACHED, extractJob: [running, running, done(EXTRACT_OUT_CHUNK1)] });
    const out = await runConceptScan(asClient(client), PAGE, { pollMs: 0, maxWaitMs: 0 });
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.chunks).toEqual([
      { chunkId: 0, state: "failed", reason: "timed out" },
      { chunkId: 1, state: "done" },
    ]);
    expect(client.scanExtract).toHaveBeenCalledTimes(3);
  });

  it("fails a chunk whose output carries an unsent block id", async () => {
    const client = fakeClient({ cached: CACHED, extractJob: [done({ ...EXTRACT_OUT, blocks: [EXTRACT_OUT.blocks[1]] }), done(EXTRACT_OUT_CHUNK1)] });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.chunks[0]).toEqual({ chunkId: 0, state: "failed", reason: "bad extraction block id" });
    expect(out.blocks.some((block) => block.blockId === "b1")).toBe(false);
  });

  it("retries a timed-out chunk once with a new job", async () => {
    const client = fakeClient({ cached: CACHED, extractJob: [running, done(EXTRACT_OUT_CHUNK0), done(EXTRACT_OUT_CHUNK1)] });
    const out = await runConceptScan(asClient(client), PAGE, { pollMs: 0, maxWaitMs: 0 });
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(client.scanExtract).toHaveBeenCalledTimes(3);
    expect(out.chunks.map((chunk) => chunk.state)).toEqual(["done", "done"]);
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
    expect(events).toEqual(["0:waiting", "1:waiting", "0:running", "0:done", "1:running", "1:done"]);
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
    const client = fakeClient({ cached: CACHED, extractJob: [failed] });
    const out = await runConceptScan(asClient(client), PAGE, OPTS);
    if (!("blocks" in out)) throw new Error(`unexpected error ${out.error}`);
    expect(out.blocks).toEqual([]);
    expect(out.chunks).toEqual([
      { chunkId: 0, state: "failed", reason: "job failed" },
      { chunkId: 1, state: "failed", reason: "job failed" },
    ]);
  });

  it("keeps only the done chunk's blocks in a mixed scan", async () => {
    const client = fakeClient({ cached: CACHED, extractJob: [done(EXTRACT_OUT_CHUNK0), failed] });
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
    expect(out).toEqual({ error: "job failed" });
    expect(client.scanExtract).not.toHaveBeenCalled();
  });

  it("returns an error instead of throwing when a core call throws", async () => {
    const client = fakeClient({ getClassificationError: new Error("core down") });
    expect(await runConceptScan(asClient(client), PAGE, OPTS)).toEqual({ error: "core down" });
  });

  it("returns an error when a cached classification has no area id", async () => {
    const client = fakeClient({ cached: { ...CACHED, areaId: undefined } });
    expect(await runConceptScan(asClient(client), PAGE, OPTS)).toEqual({ error: "classification has no area id" });
    expect(client.scanExtract).not.toHaveBeenCalled();
  });
});
