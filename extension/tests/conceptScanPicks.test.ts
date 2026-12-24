import { describe, expect, it, vi } from "vitest";
import {
  runConceptScan,
  type ConceptScanClient,
  type ConceptScanPage,
  type ScanChunkEvent,
} from "../src/conceptScan";
import type {
  JobStatus,
  ScanClassification,
  ScanExtractInput,
} from "../src/coreClient";
import type { ScannedPageMemory, ScannedPageStore } from "../src/scannedPages";
import { SCAN_CHUNK_CAP } from "../src/config";
import { scanBlocks } from "../src/scanner";

const PAGE_KEY = "https://ex.test/lesson";
const B0 = { id: "b0", text: "The TCP handshake has three steps." };
const B1 = { id: "b1", text: "Call 555-0100." };
const B2 = { id: "b2", text: "Routing picks the next hop." };
const BLOCKS = [B0, B1, B2];
const PAGE: ConceptScanPage = { pageKey: PAGE_KEY, blocks: BLOCKS };
const OPTS = { pollMs: 0, maxWaitMs: 1000 };

const CACHED: ScanClassification = {
  area_id: 3,
  topic_id: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};
/** Fresh classify output: the classifier picks block 0 and never saw block 2. */
const CLASSIFY_OUT = {
  areaId: 3,
  topicId: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
  picks: [0],
  unseen: [2],
};

const done = (output: Record<string, unknown>): JobStatus => ({
  status: "done",
  topic: null,
  known: null,
  output,
});

/**
 * The extract output of one chunk: a concept for each block, or none when `noConcepts` is set. The
 * noConcepts field is left out when `omitField` is set, as an older worker reply does.
 */
function extractOutput(
  blockId: number,
  noConcepts: boolean,
  omitField: boolean,
): Record<string, unknown> {
  const concepts = noConcepts
    ? []
    : [
        {
          word: "w",
          label: "W",
          definition: "d",
          state: "new",
          candidates: [],
        },
      ];
  const block = omitField
    ? { blockId, concepts }
    : { blockId, concepts, noConcepts };
  return { areaId: 3, topicId: 7, blocks: [block] };
}

/** A fake core: classify is job 1; each extract is a new job that answers with its own block. */
function fakeClient(opts: {
  cached: ScanClassification | null;
  noConceptsBlocks?: number[];
  omitFieldBlocks?: number[];
  failBlocks?: string[];
  /** The fresh classify output; the default names picks and unseen. */
  classifyOut?: Record<string, unknown>;
}) {
  const extracted: string[] = [];
  const jobBlock = new Map<number, number>();
  let nextId = 2;
  const client = {
    getClassification: vi.fn(async (_pageKey: string) => opts.cached),
    scanClassify: vi.fn(
      async (_pageKey: string, _chunks: unknown[], _taxonomy: string) => 1,
    ),
    scanExtract: vi.fn(async (input: ScanExtractInput) => {
      const id = nextId;
      nextId += 1;
      const block = input.blocks[0];
      if (block === undefined) throw new Error("extract without a block");
      if (opts.failBlocks?.includes(block.blockHash) === true)
        throw new Error("extract failed");
      jobBlock.set(id, block.id);
      extracted.push(block.blockHash);
      return id;
    }),
    jobStatus: vi.fn(async (id: number) => {
      if (id === 1) return done(opts.classifyOut ?? CLASSIFY_OUT);
      const index = jobBlock.get(id) ?? -1;
      return done(
        extractOutput(
          index,
          opts.noConceptsBlocks?.includes(index) === true,
          opts.omitFieldBlocks?.includes(index) === true,
        ),
      );
    }),
    cancelJob: vi.fn(async (_jobId: number) => undefined),
  };
  return { client, extracted };
}

/** An in-memory store: the same memory a real scan would keep in extension storage. */
function memoryStore(
  initial?: [string, ScannedPageMemory],
): ScannedPageStore & { entries: Map<string, ScannedPageMemory> } {
  const entries = new Map<string, ScannedPageMemory>(
    initial === undefined ? [] : [initial],
  );
  return {
    entries,
    async read(pageKey) {
      return entries.get(pageKey) ?? null;
    },
    async write(pageKey, memory) {
      entries.set(pageKey, memory);
    },
    async clear() {
      entries.clear();
    },
  };
}

const asClient = (
  c: ReturnType<typeof fakeClient>["client"],
): ConceptScanClient => c as unknown as ConceptScanClient;

describe("runConceptScan picks memory", () => {
  it("a repeat scan with a stored classification extracts the same chunks as the first scan", async () => {
    const pages = memoryStore();
    const first = fakeClient({ cached: null });
    await runConceptScan(asClient(first.client), PAGE, { ...OPTS, pages });
    const second = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(second.client), PAGE, { ...OPTS, pages });
    expect(first.extracted).toEqual(["b0"]);
    expect(second.extracted).toEqual(first.extracted);
  });

  it("a scan stopped after classify still keeps the classifier's choice for the repeat scan", async () => {
    const pages = memoryStore();
    const stop = new AbortController();
    const first = fakeClient({ cached: null });
    const stopped = await runConceptScan(asClient(first.client), PAGE, {
      ...OPTS,
      pages,
      signal: stop.signal,
      onChunk: () => stop.abort(),
    });
    expect(stopped).toMatchObject({ cancelled: true });
    const second = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(second.client), PAGE, { ...OPTS, pages });
    expect(second.extracted).toEqual(["b0"]);
  });

  it("extracts a block that is in neither stored list, such as edited text", async () => {
    const pages = memoryStore();
    await runConceptScan(asClient(fakeClient({ cached: null }).client), PAGE, {
      ...OPTS,
      pages,
    });
    // Block 1 was rejected by id "b1"; its edited text has a new id, so the stored rejection no longer applies.
    const edited: ConceptScanPage = {
      pageKey: PAGE_KEY,
      blocks: [B0, { id: "b1-edited", text: "Call now." }, B2],
    };
    const second = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(second.client), edited, { ...OPTS, pages });
    expect(second.extracted).toEqual(["b0", "b1-edited"]);
  });

  it("a page with no stored entry runs every chunk", async () => {
    const second = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(second.client), PAGE, {
      ...OPTS,
      pages: memoryStore(),
    });
    expect(second.extracted).toEqual(["b0", "b1", "b2"]);
  });

  it("a fresh classify without picks after a stored entry runs every chunk", async () => {
    // An older core sends no picks or unseen: the stored rejection of b1 and unseen of b2 must not apply.
    const pages = memoryStore([
      PAGE_KEY,
      { rejected: ["b1"], unseen: ["b2"], empty: [] },
    ]);
    const fresh = fakeClient({
      cached: null,
      classifyOut: { areaId: 3, topicId: 7, area: "Networking", topic: "Transport", candidates: [] },
    });
    await runConceptScan(asClient(fresh.client), PAGE, { ...OPTS, pages });
    expect(fresh.extracted).toEqual(["b0", "b1", "b2"]);
  });

  it("stores the page after a scan even when the classifier rejected nothing", async () => {
    const pages = memoryStore();
    const client = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(client.client), PAGE, { ...OPTS, pages });
    expect(pages.entries.get(PAGE_KEY)).toEqual({
      rejected: [],
      unseen: [],
      empty: [],
    });
  });

  it("a block whose extract found no concepts runs no job on a repeat scan", async () => {
    const pages = memoryStore();
    const events: ScanChunkEvent[] = [];
    await runConceptScan(
      asClient(fakeClient({ cached: null, noConceptsBlocks: [0] }).client),
      PAGE,
      { ...OPTS, pages },
    );
    const second = fakeClient({ cached: CACHED });
    const out = await runConceptScan(asClient(second.client), PAGE, {
      ...OPTS,
      pages,
      onChunk: (event) => events.push(event),
    });
    expect(second.extracted).toEqual([]);
    expect(
      events.find((event) => event.index === 0 && event.state === "done"),
    ).toMatchObject({ blocks: [] });
    expect(out).toMatchObject({ blocks: [] });
  });

  it("a scan stopped after a no-concepts chunk keeps that block empty for the repeat scan", async () => {
    const pages = memoryStore();
    const stop = new AbortController();
    // Both blocks are picked; b0 finds no concepts, then the Stop lands before b1 is reported.
    const first = fakeClient({
      cached: null,
      noConceptsBlocks: [0],
      classifyOut: { ...CLASSIFY_OUT, picks: [0, 1] },
    });
    const stopped = await runConceptScan(asClient(first.client), PAGE, {
      ...OPTS,
      pages,
      signal: stop.signal,
      onChunk: (event) => {
        if (event.index === 0 && event.state === "done") stop.abort();
      },
    });
    expect(stopped).toMatchObject({ cancelled: true });
    const second = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(second.client), PAGE, { ...OPTS, pages });
    expect(second.extracted).toEqual(["b1"]);
  });

  it("a repeat scan keeps the pick between two blocks with identical text", async () => {
    const text = "Press the button to open the settings of the account.";
    const doc = new DOMParser().parseFromString(
      `<p>${text}</p><p>${text}</p>`,
      "text/html",
    );
    const blocks = scanBlocks(doc).map(({ id, text }) => ({ id, text }));
    const twins: ConceptScanPage = { pageKey: PAGE_KEY, blocks };
    const pages = memoryStore();
    // CLASSIFY_OUT picks block 0 only, so its identical twin, block 1, is rejected.
    const first = fakeClient({ cached: null });
    await runConceptScan(asClient(first.client), twins, { ...OPTS, pages });
    const second = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(second.client), twins, { ...OPTS, pages });
    expect(blocks.map((block) => block.text)).toEqual([text, text]);
    expect(first.extracted).toEqual([blocks[0]?.id]);
    expect(second.extracted).toEqual(first.extracted);
  });

  it("keeps a remembered empty block that falls over the chunk cap", async () => {
    const blocks = Array.from({ length: SCAN_CHUNK_CAP + 1 }, (_, n) => ({
      id: `c${n}`,
      text: `Paragraph number ${n}.`,
    }));
    const last = `c${SCAN_CHUNK_CAP}`;
    const pages = memoryStore([
      PAGE_KEY,
      { rejected: [], unseen: [], empty: [last, "gone"] },
    ]);
    const client = fakeClient({ cached: CACHED });
    await runConceptScan(
      asClient(client.client),
      { pageKey: PAGE_KEY, blocks },
      { ...OPTS, pages },
    );
    expect(client.extracted).not.toContain(last);
    expect(pages.entries.get(PAGE_KEY)?.empty).toEqual([last]);
  });

  it("a failed chunk is extracted again on a repeat scan", async () => {
    const pages = memoryStore();
    const events: ScanChunkEvent[] = [];
    const first = fakeClient({ cached: null, failBlocks: ["b0"] });
    await runConceptScan(asClient(first.client), PAGE, {
      ...OPTS,
      pages,
      onChunk: (event) => events.push(event),
    });
    expect(
      events.some((event) => event.index === 0 && event.state === "failed"),
    ).toBe(true);
    const second = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(second.client), PAGE, { ...OPTS, pages });
    expect(second.extracted).toEqual(["b0"]);
  });

  it("a block whose extract output has no noConcepts field is extracted again on a repeat scan", async () => {
    const pages = memoryStore();
    await runConceptScan(
      asClient(fakeClient({ cached: null, omitFieldBlocks: [0] }).client),
      PAGE,
      { ...OPTS, pages },
    );
    const second = fakeClient({ cached: CACHED });
    await runConceptScan(asClient(second.client), PAGE, { ...OPTS, pages });
    expect(second.extracted).toEqual(["b0"]);
  });
});
