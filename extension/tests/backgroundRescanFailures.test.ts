import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCAN_EXTRACT_WINDOW, type ScanChunkEvent } from "../src/conceptScan";
import { fakeCoreClient } from "./helpers/coreMocks";
import { scanPageOf } from "./helpers/scanPageOf";
import { createConceptScanner } from "../src/backgroundRescan";
import type { ChromeLike, ScanResponse } from "../src/messages";
import type { TokenStore } from "../src/tokenStore";
import type { Session } from "../src/types";

const TAB = 7;
const PAGE_URL = "https://ex.test/lesson";
const SESSION = {} as Session;
/** The rescan debounce after a page change, in milliseconds (the value the scanner uses). */
const RESCAN_DEBOUNCE_MS = 1500;
const CLASSIFICATION = {
  area_id: 3,
  topic_id: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};
const PAGE_BLOCKS = [
  { id: "b1", text: "The TCP handshake has three steps." },
  { id: "b2", text: "Call 555-0100." },
];

/**
 * A tab whose blocks can change, and a fake core. An extract job fails when one of its blocks has a text in
 * `faults.texts`; a failed job stores `faults.failure` as its output (undefined stores no code).
 */
function failingPage(initial: { id: string; text: string }[]) {
  let blocks = initial;
  const faults: { texts: Set<string>; failure?: { error: string; detail: unknown[] } } = { texts: new Set() };
  const inputs = new Map<number, { id: number; text: string }[]>();
  let jobs = 0;
  const api = {
    tabs: {
      query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
      sendMessage(_tabId: number, message: { type: string }) {
        if (message.type === "scan") return Promise.resolve({ url: PAGE_URL, blocks } as ScanResponse);
        return Promise.resolve(undefined);
      },
    },
    runtime: {
      sendMessage: () => Promise.resolve(undefined),
    },
  } as unknown as ChromeLike;
  const client = fakeCoreClient({
    getClassification: () => Promise.resolve(CLASSIFICATION),
    scanExtract(input: { blocks: { id: number; text: string }[] }) {
      jobs += 1;
      inputs.set(
        jobs,
        input.blocks.map((block) => ({ id: block.id, text: block.text })),
      );
      return Promise.resolve(jobs);
    },
    jobStatus(id: number) {
      const sent = inputs.get(id) ?? [];
      if (sent.some((block) => faults.texts.has(block.text))) {
        return Promise.resolve({ status: "failed", topic: null, known: null, output: faults.failure });
      }
      return Promise.resolve({
        status: "done",
        topic: null,
        known: null,
        output: {
          areaId: 3,
          topicId: 7,
          blocks: sent.map((block) => ({ blockId: block.id, concepts: [] })),
        },
      });
    },
  });
  const scanner = createConceptScanner({
    api,
    tokens: { loadSession: () => Promise.resolve(SESSION) } as unknown as TokenStore,
    clientFor: () => client,
    pollMs: 0,
    maxWaitMs: 1000,
  });
  return {
    api,
    scanner,
    faults,
    /** Extract jobs queued so far. */
    extracts: () => jobs,
    setPage(next: { id: string; text: string }[]) {
      blocks = next;
    },
  };
}

/** Fires one page change and lets the debounced rescan finish. */
async function rescanAfterChange(scanner: ReturnType<typeof createConceptScanner>): Promise<void> {
  scanner.pageMutated(TAB);
  await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
}

function blockIdsOf(scanner: ReturnType<typeof createConceptScanner>): string[] {
  return (scanner.current()?.result.blocks ?? []).map((block) => block.blockId).sort();
}

describe("rescan keeps the blocks of failed chunks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function watched(initial = PAGE_BLOCKS) {
    const page = failingPage(initial);
    const first = await scanPageOf(page.api, page.scanner, SESSION, TAB, PAGE_URL);
    if ("error" in first) throw new Error(first.error);
    page.scanner.startRescan(TAB, PAGE_URL, first);
    return page;
  }

  it("a rescan whose second chunk job fails keeps that chunk's old block", async () => {
    const page = await watched();
    page.setPage([PAGE_BLOCKS[0], { id: "b2x", text: "Call 555-0199." }]);
    page.faults.texts.add("Call 555-0199.");
    await rescanAfterChange(page.scanner);
    expect(blockIdsOf(page.scanner)).toEqual(["b1", "b2"]);
    expect(page.scanner.current()?.result.chunks.find((status) => status.chunkId === 1)?.state).toBe("failed");
    page.scanner.stopRescan();
  });

  it("a rescan where every extract fails keeps all previous blocks", async () => {
    const page = await watched();
    page.setPage([
      { id: "b1", text: "The TCP handshake has four steps." },
      { id: "b2", text: "Call 555-0199." },
    ]);
    page.faults.texts.add("The TCP handshake has four steps.");
    page.faults.texts.add("Call 555-0199.");
    await rescanAfterChange(page.scanner);
    expect(blockIdsOf(page.scanner)).toEqual(["b1", "b2"]);
    page.scanner.stopRescan();
  });

  it("a retry after a failed rescan with a changed block id leaves one block for that chunk", async () => {
    const page = await watched();
    page.setPage([PAGE_BLOCKS[0], { id: "b2x", text: PAGE_BLOCKS[1].text }]);
    page.faults.texts.add(PAGE_BLOCKS[1].text);
    await rescanAfterChange(page.scanner);
    expect(blockIdsOf(page.scanner)).toEqual(["b1", "b2"]);
    page.faults.texts.clear();
    const event = await page.scanner.retryChunk(SESSION, 1, () => () => undefined);
    expect(event).toMatchObject({ chunkId: 1, state: "done" });
    expect(blockIdsOf(page.scanner)).toEqual(["b1", "b2x"]);
    page.scanner.stopRescan();
  });

  it("a chunk that is done with a new block does not keep the old block of its chunk", async () => {
    const page = await watched();
    page.setPage([PAGE_BLOCKS[0], { id: "b3", text: "Call 555-0199." }]);
    await rescanAfterChange(page.scanner);
    expect(blockIdsOf(page.scanner)).toEqual(["b1", "b3"]);
    page.scanner.stopRescan();
  });

  it("a chunk no longer on the page does not keep its old block", async () => {
    const page = await watched();
    page.setPage([PAGE_BLOCKS[0]]);
    await rescanAfterChange(page.scanner);
    expect(blockIdsOf(page.scanner)).toEqual(["b1"]);
    page.scanner.stopRescan();
  });

  it("a retry that fails with a stored failure code reports and keeps that code", async () => {
    const page = await watched();
    page.faults.texts.add(PAGE_BLOCKS[1].text);
    page.faults.failure = { error: "no_cloud_key", detail: [{ provider: "cloud", outcome: "no_cloud_key" }] };
    const event = await page.scanner.retryChunk(SESSION, 1, () => () => undefined);
    const expected: Partial<ScanChunkEvent> = {
      chunkId: 1,
      state: "failed",
      code: "no_cloud_key",
      detail: [{ provider: "cloud", outcome: "no_cloud_key" }],
    };
    expect(event).toMatchObject(expected);
    expect(page.scanner.current()?.result.chunks.find((status) => status.chunkId === 1)).toMatchObject({
      state: "failed",
      code: "no_cloud_key",
      detail: [{ provider: "cloud", outcome: "no_cloud_key" }],
    });
    page.scanner.stopRescan();
  });

  it("a failed chunk keeps its old block when a block is inserted above it", async () => {
    const page = await watched();
    page.setPage([{ id: "b0", text: "A new intro line." }, ...PAGE_BLOCKS]);
    page.faults.texts.add(PAGE_BLOCKS[1].text);
    await rescanAfterChange(page.scanner);
    expect(blockIdsOf(page.scanner)).toEqual(["b0", "b1", "b2"]);
    page.scanner.stopRescan();
  });

  it("a retry after a block inserted above a failed chunk keeps the other chunks and leaves one set for the chunk", async () => {
    const page = await watched([...PAGE_BLOCKS, { id: "b3", text: "Routing uses the IP header." }]);
    page.setPage([
      { id: "b0", text: "A new intro line." },
      ...PAGE_BLOCKS,
      { id: "b3", text: "Routing uses the IP header." },
    ]);
    page.faults.texts.add(PAGE_BLOCKS[1].text);
    await rescanAfterChange(page.scanner);
    expect(blockIdsOf(page.scanner)).toEqual(["b0", "b1", "b2", "b3"]);
    page.faults.texts.clear();
    const event = await page.scanner.retryChunk(SESSION, 2, () => () => undefined);
    expect(event).toMatchObject({ chunkId: 2, state: "done" });
    expect(blockIdsOf(page.scanner)).toEqual(["b0", "b1", "b2", "b3"]);
    page.scanner.stopRescan();
  });
});

describe("a rescan stops on a fatal extract failure", () => {
  const SIX = Array.from({ length: 6 }, (_, index) => ({ id: `b${index}`, text: `Block ${index} has a fact.` }));

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a rescan queues no extract job after a fatal failure, and every chunk ends failed with its code", async () => {
    const page = failingPage(SIX);
    const first = await scanPageOf(page.api, page.scanner, SESSION, TAB, PAGE_URL);
    if ("error" in first) throw new Error(first.error);
    page.scanner.startRescan(TAB, PAGE_URL, first);
    const before = page.extracts();
    const changed = SIX.map((block) => ({ id: `${block.id}x`, text: `${block.text} Changed.` }));
    page.setPage(changed);
    for (const block of changed) page.faults.texts.add(block.text);
    page.faults.failure = { error: "no_credit", detail: [] };
    // Six changed parts are over the default limit of five: the rescan waits, and the person's approval sends them.
    await rescanAfterChange(page.scanner);
    await page.scanner.scanChangedParts(SESSION);
    expect(page.extracts() - before).toBe(SCAN_EXTRACT_WINDOW);
    expect(page.scanner.current()?.result.chunks.map((chunk) => [chunk.state, chunk.code])).toEqual(
      SIX.map(() => ["failed", "no_credit"]),
    );
    page.scanner.stopRescan();
  });
});
