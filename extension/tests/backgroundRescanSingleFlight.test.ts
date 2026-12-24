import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

/** A scan request the test settles by hand. */
interface PendingScan {
  resolve(page: ScanResponse): void;
  reject(error: Error): void;
}

/**
 * A tab whose scan answers are held back while `gated` is set: each scan request then waits in `pendingScans`
 * until the test settles it. The core client answers every extract job with all its blocks and no concepts.
 */
function gatedScanner() {
  const pendingScans: PendingScan[] = [];
  const state = { gated: false, scanCalls: 0, blocked: false };
  const inputs = new Map<number, { id: number; text: string }[]>();
  let jobs = 0;
  const api = {
    tabs: {
      sendMessage(_tabId: number, message: { type: string }) {
        if (message.type !== "scan") return Promise.resolve(undefined);
        state.scanCalls += 1;
        if (!state.gated)
          return Promise.resolve({ url: PAGE_URL, blocks: PAGE_BLOCKS } as ScanResponse);
        return new Promise<ScanResponse>((resolve, reject) => {
          pendingScans.push({ resolve, reject });
        });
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
    tokens: {
      loadSession: () => Promise.resolve(SESSION),
    } as unknown as TokenStore,
    clientFor: () => client,
    pollMs: 0,
    maxWaitMs: 1000,
    blocked: () => state.blocked,
  });
  return {
    api,
    scanner,
    state,
    /** Settles the oldest held scan request and lets the scan that follows it run up to its next hold. */
    async settleScan(page: ScanResponse): Promise<void> {
      const next = pendingScans.shift();
      if (!next) throw new Error("no scan is waiting");
      next.resolve(page);
      await vi.advanceTimersByTimeAsync(0);
    },
    async failScan(error: Error): Promise<void> {
      const next = pendingScans.shift();
      if (!next) throw new Error("no scan is waiting");
      next.reject(error);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

/** Fires one page change: the debounce timer runs out and the rescan starts (or pends). */
async function mutateAndDebounce(
  scanner: ReturnType<typeof createConceptScanner>,
): Promise<void> {
  scanner.pageMutated(TAB);
  await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
}

/** A page whose first scan is done and whose rescans are held back until the test settles them. */
async function watchedPage() {
  const page = gatedScanner();
  const first = await scanPageOf(page.api, page.scanner, SESSION, TAB, PAGE_URL);
  if ("error" in first) throw new Error(first.error);
  page.scanner.startRescan(TAB, PAGE_URL, first);
  page.state.gated = true;
  page.state.scanCalls = 0;
  return page;
}

describe("rescans are single-flight with one trailing rerun", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("two rescan triggers while the first scan is unresolved run only one scan", async () => {
    const page = await watchedPage();
    await mutateAndDebounce(page.scanner);
    expect(page.state.scanCalls).toBe(1);
    await mutateAndDebounce(page.scanner);
    expect(page.state.scanCalls).toBe(1);
  });

  it("after the first scan resolves, one trailing scan runs and its result is stored", async () => {
    const page = await watchedPage();
    await mutateAndDebounce(page.scanner);
    await mutateAndDebounce(page.scanner);
    await page.settleScan({ url: PAGE_URL, blocks: PAGE_BLOCKS } as ScanResponse);
    expect(page.state.scanCalls).toBe(2);
    await page.settleScan({ url: PAGE_URL, blocks: [PAGE_BLOCKS[0]] } as ScanResponse);
    expect(page.state.scanCalls).toBe(2);
    expect(
      (page.scanner.current()?.result.blocks ?? []).map(
        (block) => block.blockId,
      ),
    ).toEqual(["b1"]);
  });

  it("five triggers during a run give one trailing run", async () => {
    const page = await watchedPage();
    await mutateAndDebounce(page.scanner);
    for (let trigger = 0; trigger < 5; trigger += 1) {
      await mutateAndDebounce(page.scanner);
    }
    expect(page.state.scanCalls).toBe(1);
    await page.settleScan({ url: PAGE_URL, blocks: PAGE_BLOCKS } as ScanResponse);
    expect(page.state.scanCalls).toBe(2);
    await page.settleScan({ url: PAGE_URL, blocks: PAGE_BLOCKS } as ScanResponse);
    expect(page.state.scanCalls).toBe(2);
  });

  it("stopping the rescan during a run gives no trailing run", async () => {
    const page = await watchedPage();
    await mutateAndDebounce(page.scanner);
    await mutateAndDebounce(page.scanner);
    page.scanner.stopRescan();
    await page.settleScan({ url: PAGE_URL, blocks: PAGE_BLOCKS } as ScanResponse);
    expect(page.state.scanCalls).toBe(1);
    expect(page.scanner.current()).toBeUndefined();
  });

  it("a failed first scan still gives one trailing run", async () => {
    const page = await watchedPage();
    await mutateAndDebounce(page.scanner);
    await mutateAndDebounce(page.scanner);
    await page.failScan(new Error("tab closed"));
    expect(page.state.scanCalls).toBe(2);
  });

  it("a pending trigger gives no trailing run when blocked() is true", async () => {
    const page = await watchedPage();
    await mutateAndDebounce(page.scanner);
    await mutateAndDebounce(page.scanner);
    page.state.blocked = true;
    await page.settleScan({ url: PAGE_URL, blocks: PAGE_BLOCKS } as ScanResponse);
    expect(page.state.scanCalls).toBe(1);
  });

  it("a pending trigger gives no trailing run when the watched page changed", async () => {
    const page = await watchedPage();
    const first = page.scanner.current()?.result;
    if (!first) throw new Error("no watched scan");
    await mutateAndDebounce(page.scanner);
    await mutateAndDebounce(page.scanner);
    page.scanner.startRescan(TAB, "https://ex.test/other", first);
    await page.settleScan({ url: PAGE_URL, blocks: PAGE_BLOCKS } as ScanResponse);
    expect(page.state.scanCalls).toBe(1);
  });
});
