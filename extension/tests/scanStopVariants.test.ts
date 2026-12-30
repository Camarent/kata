import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackend, currentScanIds, runningScanCancels } from "../src/backgroundBackend";
import { scanPageOf } from "./helpers/scanPageOf";
import { handlePanelMessage } from "../src/backgroundPanel";
import { createConceptScanner } from "../src/backgroundRescan";
import { fakeCoreClient, fakeCoreFetch } from "./helpers/coreMocks";
import type { ChromeLike, ScanResponse } from "../src/messages";
import type { StorageArea, TokenStore } from "../src/tokenStore";
import type { Session } from "../src/types";

const TAB = 7;
const PAGE_URL = "https://ex.test/lesson";
const PAGE_KEY = PAGE_URL;
const CORE_URL = "https://core.test";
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
/** New block ids (a block id is the hash of its text): the blocks are changed, so a rescan queues a job for each. */
const CHANGED_BLOCKS = [
  { id: "b1x", text: "The UDP header has four fields." },
  { id: "b2x", text: "Call 555-0100." },
];
const QUEUED = { status: "queued", topic: null, known: null } as const;

afterEach(() => {
  runningScanCancels.clear();
});

describe("Stop reaches every scan variant", () => {
  it("exports runningScanCancels from backgroundBackend next to currentScanIds", () => {
    expect(runningScanCancels).toBeInstanceOf(Set);
    expect(currentScanIds()).toEqual([]);
  });

  it("panel:scanCancel stops an auto scan and cancelJob reaches its open jobs", async () => {
    const items = new Map<string, unknown>([
      ["kata.session", { baseUrl: CORE_URL, token: "tok" }],
      ["kata.autoScanSites", ["https://ex.test"]],
    ]);
    const area: StorageArea = {
      async get(key) {
        return items.has(key) ? { [key]: items.get(key) } : {};
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) items.set(key, value);
      },
      async remove(key) {
        items.delete(key);
      },
    };
    const api = {
      tabs: {
        sendMessage(_tabId: number, message: { type: string }) {
          if (message.type === "scan") return Promise.resolve({ url: PAGE_URL, blocks: PAGE_BLOCKS } as ScanResponse);
          return Promise.resolve(undefined);
        },
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    let jobs = 0;
    let stopSent = false;
    const fetchImpl = fakeCoreFetch({
      "GET /scan/classification": () => CLASSIFICATION,
      "POST /jobs": () => ({ id: (jobs += 1) }),
      "GET /jobs/{job_id}": () => {
        // The Stop message arrives while the first job poll is open.
        if (!stopSent) {
          stopSent = true;
          void handlePanelMessage(backend, { type: "panel:scanCancel" });
        }
        return QUEUED;
      },
      "POST /jobs/{job_id}/cancel": () => undefined,
    });
    const backend = createBackend(api, area, fetchImpl as unknown as typeof fetch);
    await backend.autoScanPage(TAB, PAGE_URL);
    const cancelPaths = fetchImpl.calls
      .filter((call) => call.method === "POST" && call.url.pathname.endsWith("/cancel"))
      .map((call) => call.url.pathname)
      .sort();
    expect(cancelPaths).toEqual(["/jobs/1/cancel", "/jobs/2/cancel"]);
    // The auto scan's cancel left the set when the scan ended.
    expect(runningScanCancels.size).toBe(0);
  });
});

/**
 * A scanner over a fake tab whose jobs stay queued once `stopOnPoll` is set: the poll then fires every
 * cancel in `runningScanCancels` (what panel:scanCancel does) and answers queued. Cancels land in `cancelled`.
 */
function stoppableScanner(blocks: { id: string; text: string }[], maxWaitMs = 1000) {
  let current = blocks;
  let stopOnPoll = false;
  let hang = false;
  let jobs = 0;
  const cancelled: number[] = [];
  const inputs = new Map<number, { id: number; text: string }[]>();
  const api = {
    tabs: {
      query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
      sendMessage(_tabId: number, message: { type: string }) {
        if (message.type === "scan") return Promise.resolve({ url: PAGE_URL, blocks: current } as ScanResponse);
        return Promise.resolve(undefined);
      },
    },
    runtime: { sendMessage: () => Promise.resolve(undefined) },
  } as unknown as ChromeLike;
  const client = fakeCoreClient({
    getClassification: () => Promise.resolve(CLASSIFICATION),
    scanExtract(input: { blocks: { id: number; text: string }[] }) {
      jobs += 1;
      inputs.set(jobs, input.blocks.map((block) => ({ id: block.id, text: block.text })));
      return Promise.resolve(jobs);
    },
    jobStatus(id: number) {
      if (stopOnPoll) {
        stopOnPoll = false;
        for (const cancel of runningScanCancels) cancel();
        return Promise.resolve(QUEUED);
      }
      if (hang) return Promise.resolve(QUEUED);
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
    cancelJob(id: number) {
      cancelled.push(id);
      return Promise.resolve();
    },
  });
  const scanner = createConceptScanner({
    api,
    tokens: { loadSession: () => Promise.resolve(SESSION) } as unknown as TokenStore,
    clientFor: () => client,
    pollMs: 0,
    maxWaitMs,
    runningCancels: runningScanCancels,
  });
  return {
    api,
    scanner,
    cancelled,
    jobCount: () => jobs,
    stopOnNextPoll: () => {
      stopOnPoll = true;
    },
    hangPolls: () => {
      hang = true;
    },
    setBlocks: (next: { id: string; text: string }[]) => {
      current = next;
    },
  };
}

describe("Stop reaches a rescan queued on page change", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels the rescan's open jobs and keeps the last good result", async () => {
    const page = stoppableScanner(PAGE_BLOCKS);
    const first = await scanPageOf(page.api, page.scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    page.scanner.startRescan(TAB, PAGE_KEY, first);
    page.setBlocks(CHANGED_BLOCKS);
    page.stopOnNextPoll();
    page.scanner.pageMutated(TAB);
    await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
    // Let the rescan run to its end: its cancel leaves the set only in its finally block.
    for (let i = 0; i < 100 && runningScanCancels.size > 0; i += 1) await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    // The two extract jobs the rescan queued (the first scan's jobs 1 and 2 ended done) got one cancel each.
    expect([...page.cancelled].sort((a, b) => a - b)).toEqual([3, 4]);
    // The aborted rescan merged nothing: the watched result is still the first scan's.
    expect(page.scanner.current()?.result).toEqual(first);
    expect(runningScanCancels.size).toBe(0);
    page.scanner.stopRescan();
  });

  it("queues no new extract job after Stop when a change arrived during the rescan", async () => {
    const page = stoppableScanner(PAGE_BLOCKS, 60_000);
    const first = await scanPageOf(page.api, page.scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    page.scanner.startRescan(TAB, PAGE_KEY, first);
    page.setBlocks(CHANGED_BLOCKS);
    page.hangPolls();
    page.scanner.pageMutated(TAB);
    await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
    // The rescan runs (its cancel is registered); a second change arrives while it runs.
    expect(runningScanCancels.size).toBe(1);
    page.scanner.pageMutated(TAB);
    await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
    // Stop fires while the rescan's jobs are open.
    page.stopOnNextPoll();
    for (let i = 0; i < 100 && runningScanCancels.size > 0; i += 1) await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS * 2);
    // The trailing pending run did not happen: no scanExtract was queued after the Stop.
    expect(page.jobCount()).toBe(4);
    expect([...page.cancelled].sort((a, b) => a - b)).toEqual([3, 4]);
    expect(page.scanner.current()?.result).toEqual(first);
    page.scanner.stopRescan();
  });
});

describe("Stop reaches a chunk retry", () => {
  it("sends one cancelJob for the retry's open extract job", async () => {
    const page = stoppableScanner(PAGE_BLOCKS);
    const first = await scanPageOf(page.api, page.scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    page.scanner.startRescan(TAB, PAGE_KEY, first);
    // What runCancellableScan does for panel:scanRetryChunk: register a cancel that aborts the scan signal.
    const controller = new AbortController();
    const cancel = (): void => controller.abort();
    runningScanCancels.add(cancel);
    page.stopOnNextPoll();
    try {
      const result = await page.scanner.retryChunk(SESSION, 1, () => () => undefined, controller.signal);
      expect(result).toEqual({ error: "scan cancelled", cancelled: true });
    } finally {
      runningScanCancels.delete(cancel);
    }
    // The retry's extract job (id 3, after the first scan's 1 and 2) got exactly one cancel.
    expect(page.cancelled).toEqual([3]);
    page.scanner.stopRescan();
  });
});
