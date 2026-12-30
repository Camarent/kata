import { describe, expect, it } from "vitest";
import { runConceptScan, type ConceptScanClient, type ConceptScanPage } from "../src/conceptScan";
import { createConceptScanner } from "../src/backgroundRescan";
import type { JobStatus, ScanClassification, ScanExtractInput } from "../src/coreClient";
import { readPage } from "../src/pageRead";
import type { ChromeLike, ScanResponse } from "../src/messages";
import { LAST_SCAN_USE_STORAGE_KEY, loadLastScanUse, saveLastScanUse, type ScanJobUsageRow, type ScanUseReport } from "../src/scanUsage";
import type { StorageArea, TokenStore } from "../src/tokenStore";
import type { Session } from "../src/types";
import { fakeCoreClient } from "./helpers/coreMocks";

const OPTS = { pollMs: 0, maxWaitMs: 1000 };
const TAB = 7;
const PAGE_URL = "https://ex.test/lesson";
const SESSION = {} as Session;
const TWO_BLOCKS = [
  { id: "b1", text: "The TCP handshake has three steps." },
  { id: "b2", text: "Call 555-0100." },
];
const PAGE: ConceptScanPage = { pageKey: PAGE_URL, url: PAGE_URL, title: "Lesson 4", blocks: TWO_BLOCKS };
const CLASSIFY_OUT = { areaId: 3, topicId: 7, area: "Networking", topic: "Transport", candidates: [] };
const CACHED: ScanClassification = { area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] };
const running: JobStatus = { status: "running", topic: null, known: null };

const done = (output: Record<string, unknown>): JobStatus => ({ status: "done", topic: null, known: null, output });

const row = (model: string, calls: number, input_tokens: number, output_tokens: number): ScanJobUsageRow => ({
  model,
  calls,
  input_tokens,
  output_tokens,
});

/**
 * A fake core without a cached classification. Job 1 is the classify job; each extract job answers with its
 * chunk index as blockId. Every job's output carries `usageOf(jobId)` as its `usage`; a job in `pending` never ends.
 */
function fakeCore(usageOf: (jobId: number) => unknown, pending: ReadonlySet<number> = new Set()): ConceptScanClient {
  const chunkOf = new Map<number, number>();
  let lastId = 1;
  return {
    getClassification: async () => null,
    scanClassify: async () => 1,
    scanExtract: async (input: ScanExtractInput) => {
      lastId += 1;
      chunkOf.set(lastId, input.blocks[0]?.id ?? -1);
      return lastId;
    },
    jobStatus: async (jobId: number) => {
      if (pending.has(jobId)) return running;
      const blockId = chunkOf.get(jobId);
      const usage = usageOf(jobId);
      if (blockId === undefined) return done({ ...CLASSIFY_OUT, usage });
      return done({ blocks: [{ blockId, concepts: [] }], usage });
    },
    cancelJob: async () => undefined,
  };
}

/** The same fake core with the page's classification already stored, so no classify job runs. */
function cachedCore(usageOf: (jobId: number) => unknown): ConceptScanClient {
  return { ...fakeCore(usageOf), getClassification: async () => CACHED };
}

function memoryArea(): StorageArea {
  const items = new Map<string, unknown>();
  return {
    get: async (key) => (items.has(key) ? { [key]: items.get(key) } : {}),
    set: async (values) => {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    remove: async (key) => {
      items.delete(key);
    },
  };
}

/** A scanner over one tab whose page is TWO_BLOCKS, with a fake core; every report it makes is kept in `reports`. */
function scannerWith(core: ConceptScanClient) {
  const reports: ScanUseReport[] = [];
  const api = {
    tabs: {
      query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
      sendMessage: (_tabId: number, message: { type: string }) =>
        Promise.resolve(message.type === "scan" ? ({ url: PAGE_URL, blocks: TWO_BLOCKS } as ScanResponse) : undefined),
    },
    runtime: { sendMessage: () => Promise.resolve(undefined) },
  } as unknown as ChromeLike;
  const tokens = { loadSession: () => Promise.resolve(SESSION) } as unknown as TokenStore;
  const scanner = createConceptScanner({
    api,
    tokens,
    clientFor: () => fakeCoreClient(core),
    pollMs: 0,
    maxWaitMs: 1000,
    reportScanUse: (report) => {
      reports.push(report);
    },
  });
  return { api, scanner, reports };
}

describe("a scan's use is the sum of its own jobs", () => {
  it("sums classify and extract jobs by model", async () => {
    const usage: Record<number, ScanJobUsageRow[]> = {
      1: [row("m1", 1, 100, 10)],
      2: [row("m1", 1, 200, 20)],
      3: [row("m2", 1, 50, 5)],
    };
    const result = await runConceptScan(fakeCore((id) => usage[id]), PAGE, OPTS);
    expect(result).toMatchObject({ usage: [row("m1", 2, 300, 30), row("m2", 1, 50, 5)] });
  });

  it("two scans at once keep their own sums", async () => {
    const otherPage: ConceptScanPage = { pageKey: "https://ex.test/other", url: "https://ex.test/other", blocks: TWO_BLOCKS };
    const [first, second] = await Promise.all([
      runConceptScan(fakeCore(() => [row("a", 1, 1, 1)]), PAGE, OPTS),
      runConceptScan(fakeCore(() => [row("b", 1, 2, 2)]), otherPage, OPTS),
    ]);
    expect(first).toMatchObject({ usage: [row("a", 3, 3, 3)] });
    expect(second).toMatchObject({ usage: [row("b", 3, 6, 6)] });
  });

  it("a stopped scan reports its finished jobs", async () => {
    const controller = new AbortController();
    const core = fakeCore((id) => (id === 1 ? [row("m1", 1, 1, 1)] : [row("m1", 1, 5, 5)]), new Set([3]));
    const result = await runConceptScan(core, PAGE, {
      ...OPTS,
      signal: controller.signal,
      onChunk: (event) => {
        if (event.state === "done") controller.abort();
      },
    });
    expect(result).toMatchObject({ error: "scan cancelled", cancelled: true, usage: [row("m1", 2, 6, 6)] });
  });

  it("an older server gives no usage", async () => {
    const result = await runConceptScan(fakeCore(() => undefined), PAGE, OPTS);
    expect(result).not.toHaveProperty("usage");
  });

  it("a malformed usage list reads as no usage", async () => {
    const malformed = [{ model: "m1", calls: -1, input_tokens: 1, output_tokens: 1 }];
    const result = await runConceptScan(fakeCore(() => malformed), PAGE, OPTS);
    expect(result).not.toHaveProperty("usage");
  });

  it("a rescan is saved as changes", async () => {
    const { api, scanner, reports } = scannerWith(cachedCore(() => [row("m1", 1, 1, 1)]));
    const read = await readPage(api, TAB);
    if (read.kind === "refused") throw new Error(read.refusal);
    await scanner.scanBlocks(SESSION, TAB, PAGE_URL, read.page, undefined, undefined, new Set(["b1"]));
    const area = memoryArea();
    for (const report of reports) await saveLastScanUse(area, report);
    expect(reports.map((report) => report.kind)).toEqual(["changes"]);
    expect(await loadLastScanUse(area)).toEqual({ pageKey: PAGE_URL, kind: "changes", rows: [row("m1", 1, 1, 1)] });
  });

  it("a retry adds to its page", async () => {
    const { api, scanner, reports } = scannerWith(cachedCore(() => [row("m1", 1, 1, 1)]));
    const read = await readPage(api, TAB);
    if (read.kind === "refused") throw new Error(read.refusal);
    const first = await scanner.scanBlocks(SESSION, TAB, PAGE_URL, read.page);
    if ("error" in first) throw new Error(first.error);
    scanner.startRescan(TAB, PAGE_URL, first);
    await scanner.retryChunk(SESSION, 1, () => () => undefined);
    const area = memoryArea();
    for (const report of reports) await saveLastScanUse(area, report);
    expect(reports.map((report) => report.kind)).toEqual(["scan", "retry"]);
    expect(await loadLastScanUse(area)).toEqual({ pageKey: PAGE_URL, kind: "scan", rows: [row("m1", 3, 3, 3)] });
  });

  it("a retry with no record of its page is not saved", async () => {
    const area = memoryArea();
    await saveLastScanUse(area, { pageKey: "https://other.example/", kind: "scan", rows: [row("m1", 1, 1, 1)] });
    await saveLastScanUse(area, { pageKey: PAGE_URL, kind: "retry", rows: [row("m1", 2, 2, 2)] });
    expect(await loadLastScanUse(area)).toEqual({ pageKey: "https://other.example/", kind: "scan", rows: [row("m1", 1, 1, 1)] });
  });

  it("a malformed record reads as none", async () => {
    const malformed: unknown[] = [
      { pageKey: 1, kind: "scan", rows: [] },
      { pageKey: PAGE_URL, kind: "scan", rows: [{ model: "m1", calls: -1, input_tokens: 1, output_tokens: 1 }] },
      { pageKey: PAGE_URL, kind: "scan", rows: [{ model: "m1", calls: 1, input_tokens: "1", output_tokens: 1 }] },
      { pageKey: PAGE_URL, kind: "other", rows: [] },
    ];
    for (const value of malformed) {
      const area = memoryArea();
      await area.set({ [LAST_SCAN_USE_STORAGE_KEY]: value });
      expect(await loadLastScanUse(area)).toBeUndefined();
    }
  });
});
