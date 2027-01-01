import { afterEach, describe, expect, it, vi } from "vitest";
import { wireBackground } from "../src/background";
import { scanPageOf } from "./helpers/scanPageOf";
import {
  createBackend,
  endScanReport,
  reportChunks as reportScanChunks,
  shownHighlights,
  type Backend,
} from "../src/backgroundBackend";
import type {
  ConceptScanError,
  ConceptScanResult,
  ScanChunkEvent,
} from "../src/conceptScan";
import { createConceptScanner } from "../src/backgroundRescan";
import { createPublishBackend } from "../src/backgroundBackendPublish";
import { fakeCoreClient } from "./helpers/coreMocks";
import type { CoursesApi, RegeneratePreview } from "../src/coreClientCourses";
import { handlePanelMessage, isPanelMessage } from "../src/backgroundPanel";
import { CoreHttpError } from "../src/coreClientErrors";
import type { ChromeLike, PanelMessage, ScanResponse } from "../src/messages";
import { openFallbackPanel } from "../src/panelFallback";
import { requestActiveSite, type SiteGrantApi } from "../src/sidepanelSettings";
import type { StorageArea, TokenStore } from "../src/tokenStore";
import type { Session } from "../src/types";

const TAB = 7;

/** Every scan reporter a test creates; the afterEach below ends each one so the module-global running set stays empty. */
const createdReporters: ReturnType<typeof reportScanChunks>[] = [];

function reportChunks(
  ...args: Parameters<typeof reportScanChunks>
): ReturnType<typeof reportScanChunks> {
  const report = reportScanChunks(...args);
  createdReporters.push(report);
  return report;
}

afterEach(() => {
  for (const report of createdReporters.splice(0)) endScanReport(report);
});

const CORE_URL = "https://core.test";
const SESSION_KEY = "kata.session";
const PAGE_URL = "https://ex.test/lesson";
const SESSION = {} as Session;
const CLASSIFICATION = {
  area_id: 3,
  topic_id: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};

/**
 * A tab with two blocks and a fake core: the classification is cached and every extract job answers with
 * the blocks it was sent. `log` lists the highlight messages and the end of each scan, in order.
 */
function pageWithChunks(blocks: { id: string; text: string }[]) {
  const progress: { chunkId: number; state: string; total?: number }[] = [];
  const highlights: { results: { blockId: string }[] }[] = [];
  const log: string[] = [];
  const extracted: { id: number; text: string }[][] = [];
  const outputs = new Map<number, Record<string, unknown>>();
  let failNext = false;
  const api = {
    tabs: {
      query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
      sendMessage(
        _tabId: number,
        message: { type: string; results?: { blockId: string }[] },
      ) {
        if (message.type === "scan")
          return Promise.resolve({ url: PAGE_URL, blocks } as ScanResponse);
        if (message.type === "highlight") {
          highlights.push({ results: message.results ?? [] });
          log.push("highlight");
        }
        return Promise.resolve(undefined);
      },
    },
    runtime: {
      sendMessage(message: { chunkId: number; state: string; total?: number }) {
        progress.push({
          chunkId: message.chunkId,
          state: message.state,
          total: message.total,
        });
        return Promise.resolve(undefined);
      },
    },
  } as unknown as ChromeLike;
  let jobs = 0;
  const client = fakeCoreClient({
    getClassification: () => Promise.resolve(CLASSIFICATION),
    scanExtract(input: { blocks: { id: number; text: string }[] }) {
      extracted.push(
        input.blocks.map((block) => ({ id: block.id, text: block.text })),
      );
      jobs += 1;
      const output = {
        areaId: 3,
        topicId: 7,
        blocks: input.blocks.map((block) => ({
          blockId: block.id,
          concepts: [],
        })),
      };
      outputs.set(jobs, output);
      return Promise.resolve(jobs);
    },
    jobStatus(id: number) {
      if (failNext)
        return Promise.resolve({ status: "failed", topic: null, known: null });
      return Promise.resolve({
        status: "done",
        topic: null,
        known: null,
        output: outputs.get(id),
      });
    },
  });
  const scanner = createConceptScanner({
    api,
    tokens: {} as TokenStore,
    clientFor: () => client,
    pollMs: 0,
    maxWaitMs: 1000,
  });
  return {
    api,
    scanner,
    progress,
    highlights,
    log,
    extracted,
    failNext: (on: boolean) => {
      failNext = on;
    },
  };
}

const PAGE_BLOCKS = [
  { id: "b1", text: "The TCP handshake has three steps." },
  { id: "b2", text: "Call 555-0100." },
];
const PAGE_KEY = PAGE_URL;

/** A backend whose concept scan waits until the test resolves it; records the signal each scan got. */
function scanBackend() {
  const scans: {
    signal?: AbortSignal;
    resolve: (result: ConceptScanResult | ConceptScanError) => void;
  }[] = [];
  const backend = {
    scanConcepts(signal?: AbortSignal) {
      return new Promise<ConceptScanResult | ConceptScanError>((resolve) =>
        scans.push({ signal, resolve }),
      );
    },
  } as unknown as Backend;
  return { backend, scans };
}

describe("card:openPanel message wiring", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Fake `chrome` that captures the runtime message listener. `firefox` drops sidePanel, so
   * openPanel goes through sidebarAction; `openImpl` can reject, as Firefox does outside a user
   * input handler. `errors` collects console.error calls.
   */
  function cardChrome(
    options: { firefox?: boolean; openImpl?: () => Promise<void> } = {},
  ) {
    let messageListener:
      | ((
          message: unknown,
          sender: unknown,
          sendResponse: (response: unknown) => void,
        ) => boolean | void)
      | undefined;
    const open = vi.fn(options.openImpl ?? (async () => undefined));
    const sidebarOpen = vi.fn(options.openImpl ?? (async () => undefined));
    const create = vi.fn(async () => ({}));
    const errors: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    const api = {
      action: { onClicked: { addListener: () => undefined } },
      sidePanel: options.firefox === true ? undefined : { open },
      sidebarAction: { open: sidebarOpen },
      tabs: {
        query: vi.fn(async () => []),
        sendMessage: vi.fn(async () => undefined),
        create,
        onUpdated: { addListener: () => undefined },
      },
      runtime: {
        onMessage: {
          addListener(
            listener: (
              message: unknown,
              sender: unknown,
              sendResponse: (response: unknown) => void,
            ) => boolean | void,
          ) {
            messageListener = listener;
          },
        },
        sendMessage: vi.fn(async () => undefined),
        getURL: (path: string) => `moz-extension://ext.test/${path}`,
      },
      scripting: {
        registerContentScripts: vi.fn(),
        unregisterContentScripts: vi.fn(),
      },
    } as unknown as ChromeLike;
    wireBackground(api, {} as Backend);
    return {
      open,
      sidebarOpen,
      create,
      errors,
      send: (message: unknown, sender: unknown) =>
        messageListener?.(message, sender, () => undefined),
    };
  }

  it("opens the side panel with the sender tab's windowId", () => {
    const chrome = cardChrome();
    chrome.send({ type: "card:openPanel" }, { tab: { id: 7, windowId: 4 } });
    expect(chrome.open).toHaveBeenCalledWith({ windowId: 4 });
    expect(chrome.create).not.toHaveBeenCalled();
    expect(chrome.errors).toEqual([]);
  });

  it("without a sender tab logs an error and opens nothing", () => {
    const chrome = cardChrome();
    chrome.send({ type: "card:openPanel" }, {});
    expect(chrome.open).not.toHaveBeenCalled();
    expect(chrome.create).not.toHaveBeenCalled();
    expect(chrome.errors).toHaveLength(1);
    expect(String(chrome.errors[0][0])).toContain("no sender tab");
  });

  it("when sidebarAction.open rejects without a user input handler, logs the error and opens the panel page in a tab of that window", async () => {
    const chrome = cardChrome({
      firefox: true,
      openImpl: () =>
        Promise.reject(
          new Error(
            "sidebarAction.open may only be called from a user input handler",
          ),
        ),
    });
    chrome.send(
      { type: "card:openPanel" },
      { tab: { id: 7, windowId: 4, active: true } },
    );
    await vi.waitFor(() =>
      expect(chrome.create).toHaveBeenCalledWith({
        url: "moz-extension://ext.test/sidepanel.html",
        windowId: 4,
      }),
    );
    expect(chrome.sidebarOpen).toHaveBeenCalledOnce();
    expect(chrome.errors).toHaveLength(1);
    expect(String(chrome.errors[0][0])).toContain("user input handler");
  });
});

describe("background panel handler", () => {
  it("accepts the scan retry message of one chunk as a panel message", () => {
    expect(isPanelMessage({ type: "panel:scanRetryChunk", chunkId: 3 })).toBe(
      true,
    );
    expect(
      isPanelMessage({ type: "panel:scanRetryChunkNot", chunkId: 3 }),
    ).toBe(false);
  });

  it("a retry message runs that chunk only and replies with its final event", async () => {
    const retried: { chunkId: number; signal?: AbortSignal }[] = [];
    const event: ScanChunkEvent = {
      chunkId: 3,
      state: "done",
      index: 3,
      total: 5,
      blocks: [],
    };
    const backend = {
      retryScanChunk(chunkId: number, signal?: AbortSignal) {
        retried.push({ chunkId, signal });
        return Promise.resolve(event);
      },
    } as unknown as Backend;
    const reply = await handlePanelMessage(backend, {
      type: "panel:scanRetryChunk",
      chunkId: 3,
    });
    expect(reply).toEqual({ ok: true, data: event });
    expect(retried.map((call) => call.chunkId)).toEqual([3]);
  });

  it("refuses a retry message whose chunk id is not a number, without calling the backend", async () => {
    const retried: number[] = [];
    const backend = {
      retryScanChunk(chunkId: number) {
        retried.push(chunkId);
        return Promise.resolve({
          chunkId,
          state: "done",
          index: chunkId,
          total: 1,
          blocks: [],
        });
      },
    } as unknown as Backend;
    const reply = await handlePanelMessage(backend, {
      type: "panel:scanRetryChunk",
      chunkId: "3",
    } as unknown as PanelMessage);
    expect(reply).toEqual({ ok: false, error: "chunk id is not a number" });
    expect(retried).toEqual([]);
  });

  it("panel:monthUsage answers the month rows", async () => {
    const rows = [
      {
        model: "claude-sonnet-5-6",
        input_tokens: 1000,
        output_tokens: 200,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        calls: 2,
      },
    ];
    let asked = 0;
    const backend = {
      monthUsage() {
        asked += 1;
        return Promise.resolve(rows);
      },
    } as unknown as Backend;
    const reply = await handlePanelMessage(backend, { type: "panel:monthUsage" });
    expect(reply).toEqual({ ok: true, data: rows });
    expect(asked).toBe(1);
  });

  it("replies with the not-available error for an image action, without calling the backend", async () => {
    const reply = await handlePanelMessage({} as Backend, {
      type: "panel:imageAction",
      label: "Explain",
    });
    expect(reply).toEqual({
      ok: false,
      error: "image concepts are not available yet",
    });
  });

  it("an add of the current site that the backend refuses replies with the error, not a throw", async () => {
    const backend = {
      addCurrentSite: async () => Promise.reject(new TypeError("Invalid URL")),
    } as unknown as Backend;
    expect(
      await handlePanelMessage(backend, {
        type: "panel:addCurrentSite",
        origin: "https://a.example",
      }),
    ).toEqual({ ok: false, error: "Invalid URL" });
  });

  it("a page pick replies with the backend's picked page", async () => {
    const picked = { url: "https://ex.test/lesson", text: "Lesson text." };
    const backend = { pagePick: async () => picked } as unknown as Backend;
    expect(
      await handlePanelMessage(backend, { type: "panel:pagePick" }),
    ).toEqual({ ok: true, data: picked });
  });

  it("a page pick the backend refuses replies with the reason, not a throw", async () => {
    const backend = {
      pagePick: async () =>
        Promise.reject(new Error("page has no text blocks")),
    } as unknown as Backend;
    expect(
      await handlePanelMessage(backend, { type: "panel:pagePick" }),
    ).toEqual({ ok: false, error: "page has no text blocks" });
  });

  it("a cancel aborts the running backend scan and replies scan cancelled", async () => {
    const { backend, scans } = scanBackend();
    const scan = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    expect(
      await handlePanelMessage(backend, { type: "panel:scanCancel" }),
    ).toEqual({ ok: true });
    expect(await scan).toEqual({
      ok: true,
      data: { error: "scan cancelled" },
      cancelled: true,
    });
    expect(scans[0].signal?.aborted).toBe(true);
  });

  it("a cancel aborts every scan that overlaps it", async () => {
    const { backend, scans } = scanBackend();
    const first = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    const second = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    expect(
      await handlePanelMessage(backend, { type: "panel:scanCancel" }),
    ).toEqual({ ok: true });
    expect(await first).toEqual({
      ok: true,
      data: { error: "scan cancelled" },
      cancelled: true,
    });
    expect(await second).toEqual({
      ok: true,
      data: { error: "scan cancelled" },
      cancelled: true,
    });
    expect(scans[0].signal?.aborted).toBe(true);
    expect(scans[1].signal?.aborted).toBe(true);
  });

  it("a cancel reply names every scan run that reports, not only the last one", async () => {
    const { backend } = scanBackend();
    const ids: string[] = [];
    const api = {
      runtime: {
        sendMessage(message: { scanId?: string }) {
          if (message.scanId !== undefined) ids.push(message.scanId);
          return Promise.resolve(undefined);
        },
      },
      tabs: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const first = reportChunks(api, TAB);
    const second = reportChunks(api, TAB);
    try {
      first({ chunkId: 0, state: "running" } as unknown as ScanChunkEvent);
      second({ chunkId: 0, state: "running" } as unknown as ScanChunkEvent);
      expect(ids).toHaveLength(2);
      const reply = await handlePanelMessage(backend, {
        type: "panel:scanCancel",
      });
      expect(reply).toEqual({
        ok: true,
        data: { scanIds: expect.arrayContaining([ids[0], ids[1]]) },
      });
      endScanReport(first);
      endScanReport(second);
      const after = await handlePanelMessage(backend, {
        type: "panel:scanCancel",
      });
      const afterIds = JSON.stringify(after);
      expect(afterIds).not.toContain(ids[0]);
      expect(afterIds).not.toContain(ids[1]);
    } finally {
      endScanReport(first);
      endScanReport(second);
    }
  });

  it("an older scan that ends does not clear the cancel of the newer scan", async () => {
    const { backend, scans } = scanBackend();
    const first = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    const second = handlePanelMessage(backend, { type: "panel:scanConcepts" });
    scans[0].resolve({ error: "page gave no blocks" });
    expect(await first).toEqual({
      ok: true,
      data: { error: "page gave no blocks" },
    });
    await handlePanelMessage(backend, { type: "panel:scanCancel" });
    expect(await second).toEqual({
      ok: true,
      data: { error: "scan cancelled" },
      cancelled: true,
    });
    expect(scans[1].signal?.aborted).toBe(true);
    expect(scans[0].signal?.aborted).toBe(false);
  });
});

describe("concept scan over a fake tab", () => {
  it("streams each chunk and highlights each done chunk before the scan ends, keeping earlier highlights", async () => {
    const { api, scanner, progress, highlights, log } =
      pageWithChunks(PAGE_BLOCKS);
    const result = await scanPageOf(
      api,
      scanner,
      SESSION,
      TAB,
      PAGE_KEY,
      undefined,
      reportChunks(api, TAB),
    );
    log.push("end");
    expect("error" in result).toBe(false);
    expect(
      progress
        .filter((item) => item.state === "done")
        .map((item) => item.chunkId),
    ).toEqual([0, 1]);
    expect(log).toEqual(["highlight", "highlight", "end"]);
    expect(
      highlights.map((message) => message.results.map((item) => item.blockId)),
    ).toEqual([["b1"], ["b1", "b2"]]);
  });

  it("a scan cancelled after its first done chunk keeps that chunk's highlight and sends no later one", async () => {
    const { api, scanner, highlights, log } = pageWithChunks(PAGE_BLOCKS);
    const controller = new AbortController();
    const report = reportChunks(api, TAB);
    const result = await scanPageOf(
      api,
      scanner,
      SESSION,
      TAB,
      PAGE_KEY,
      controller.signal,
      (event) => {
        report(event);
        if (event.state === "done") controller.abort();
      },
    );
    expect(result).toEqual({ error: "scan cancelled", cancelled: true });
    expect(log).toEqual(["highlight"]);
    expect(
      highlights.map((message) => message.results.map((item) => item.blockId)),
    ).toEqual([["b1"]]);
  });

  it("a retry runs only the named chunk, broadcasts its running and done events and highlights every shown block", async () => {
    const { api, scanner, progress, highlights, extracted } =
      pageWithChunks(PAGE_BLOCKS);
    const first = await scanPageOf(api, scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    scanner.startRescan(TAB, PAGE_KEY, first);
    progress.length = 0;
    extracted.length = 0;
    highlights.length = 0;
    const event = await scanner.retryChunk(
      SESSION,
      1,
      (watched) =>
        reportChunks(api, watched.tabId, shownHighlights(watched.result)),
      undefined,
    );
    expect(event).toMatchObject({ chunkId: 1, state: "done" });
    expect(progress.map((item) => [item.chunkId, item.state])).toEqual([
      [1, "running"],
      [1, "done"],
    ]);
    expect(progress.map((item) => item.total)).toEqual([2, 2]);
    expect(extracted).toEqual([[{ id: 1, text: PAGE_BLOCKS[1].text }]]);
    expect(
      highlights
        .at(-1)
        ?.results.map((item) => item.blockId)
        .sort(),
    ).toEqual(["b1", "b2"]);
    scanner.stopRescan();
  });

  it("a retry total counts the chunks not skipped", async () => {
    const { api, scanner, progress } = pageWithChunks(PAGE_BLOCKS);
    const first = await scanPageOf(api, scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    const skipped = {
      ...first,
      chunks: first.chunks.map((chunk, index) =>
        index === 1 ? { ...chunk, state: "skipped" as const } : chunk,
      ),
    };
    scanner.startRescan(TAB, PAGE_KEY, skipped);
    progress.length = 0;
    const event = await scanner.retryChunk(
      SESSION,
      0,
      (watched) => reportChunks(api, watched.tabId),
      undefined,
    );
    expect(event).toMatchObject({ chunkId: 0, state: "done", total: 1 });
    expect(progress.map((item) => item.total)).toEqual([1, 1]);
    scanner.stopRescan();
  });

  it("a retry of a skipped chunk counts that chunk in the total", async () => {
    const { api, scanner, progress } = pageWithChunks(PAGE_BLOCKS);
    const first = await scanPageOf(api, scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    const skipped = {
      ...first,
      chunks: first.chunks.map((chunk, index) =>
        index === 1 ? { ...chunk, state: "skipped" as const } : chunk,
      ),
    };
    scanner.startRescan(TAB, PAGE_KEY, skipped);
    progress.length = 0;
    const event = await scanner.retryChunk(
      SESSION,
      1,
      (watched) => reportChunks(api, watched.tabId),
      undefined,
    );
    expect(event).toMatchObject({ chunkId: 1, state: "done", total: 2 });
    expect(progress.map((item) => item.total)).toEqual([2, 2]);
    scanner.stopRescan();
  });

  it("a failed retry of a done chunk keeps that chunk's blocks in the watched result", async () => {
    const { api, scanner, failNext } = pageWithChunks(PAGE_BLOCKS);
    const first = await scanPageOf(api, scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    scanner.startRescan(TAB, PAGE_KEY, first);
    failNext(true);
    const event = await scanner.retryChunk(SESSION, 1, (watched) =>
      reportChunks(api, watched.tabId, shownHighlights(watched.result)),
    );
    expect(event).toMatchObject({ chunkId: 1, state: "failed" });
    const watched = scanner.current();
    expect(watched?.result.blocks.map((block) => block.blockId).sort()).toEqual(
      ["b1", "b2"],
    );
    expect(
      watched?.result.chunks.find((status) => status.chunkId === 1)?.state,
    ).toBe("failed");
    scanner.stopRescan();
  });

  it("a retry of an edited block with the same block count replaces that chunk's old blocks", async () => {
    const blocks = [...PAGE_BLOCKS];
    const { api, scanner, highlights } = pageWithChunks(blocks);
    const first = await scanPageOf(api, scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    scanner.startRescan(TAB, PAGE_KEY, first);
    highlights.length = 0;
    blocks[1] = { id: "b3", text: "Call 555-0199." };
    const event = await scanner.retryChunk(SESSION, 1, (watched) =>
      reportChunks(api, watched.tabId, shownHighlights(watched.result)),
    );
    expect(event).toMatchObject({ chunkId: 1, state: "done" });
    expect(
      scanner
        .current()
        ?.result.blocks.map((block) => block.blockId)
        .sort(),
    ).toEqual(["b1", "b3"]);
    // The highlight the done chunk sends shows the new block only, not the replaced one.
    expect(
      highlights
        .at(-1)
        ?.results.map((item) => item.blockId)
        .sort(),
    ).toEqual(["b1", "b3"]);
    expect(scanner.current()?.result.chunks[1]).toEqual({
      chunkId: 1,
      state: "done",
    });
    scanner.stopRescan();
  });

  it("a cancelled retry ends its chunk with a failed event and replies scan cancelled", async () => {
    const { api, scanner, progress } = pageWithChunks(PAGE_BLOCKS);
    const first = await scanPageOf(api, scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    scanner.startRescan(TAB, PAGE_KEY, first);
    progress.length = 0;
    const controller = new AbortController();
    controller.abort();
    const event = await scanner.retryChunk(
      SESSION,
      1,
      (watched) =>
        reportChunks(api, watched.tabId, shownHighlights(watched.result)),
      controller.signal,
    );
    expect(event).toEqual({ error: "scan cancelled", cancelled: true });
    // The aborted retry never gets a slot, so it never reports running; it still ends its chunk as failed.
    expect(progress.map((item) => [item.chunkId, item.state])).toEqual([[1, "failed"]]);
    expect(
      scanner.current()?.result.chunks.find((status) => status.chunkId === 1)
        ?.state,
    ).toBe("failed");
    scanner.stopRescan();
  });

  it("a retry refuses when the page has changed its block count since the scan", async () => {
    const blocks = [...PAGE_BLOCKS];
    const { api, scanner, extracted } = pageWithChunks(blocks);
    const first = await scanPageOf(api, scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    scanner.startRescan(TAB, PAGE_KEY, first);
    extracted.length = 0;
    blocks.length = 1;
    const event = await scanner.retryChunk(SESSION, 1, (watched) =>
      reportChunks(api, watched.tabId, shownHighlights(watched.result)),
    );
    expect(event).toEqual({ error: "page changed since the scan" });
    expect(extracted).toEqual([]);
    scanner.stopRescan();
  });
});

describe("concept rescan stops on navigation only to another page", () => {
  async function watchedScanner() {
    const { api, scanner } = pageWithChunks(PAGE_BLOCKS);
    const first = await scanPageOf(api, scanner, SESSION, TAB, PAGE_KEY);
    if ("error" in first) throw new Error(first.error);
    scanner.startRescan(TAB, PAGE_KEY, first);
    return { api, scanner };
  }

  it("a fragment-only change of the watched page keeps the rescan", async () => {
    const { scanner } = await watchedScanner();
    scanner.tabNavigated(TAB, `${PAGE_URL}#part-2`);
    expect(scanner.current()).toBeDefined();
    scanner.stopRescan();
  });

  it("navigation to another page stops the rescan", async () => {
    const { scanner } = await watchedScanner();
    scanner.tabNavigated(TAB, "https://ex.test/other-lesson");
    expect(scanner.current()).toBeUndefined();
  });

  it("an unparsable url counts as another page and stops the rescan", async () => {
    const { scanner } = await watchedScanner();
    scanner.tabNavigated(TAB, "not a url");
    expect(scanner.current()).toBeUndefined();
  });
});

const PANEL_TAB = 90;
const PANEL_ORIGIN = "moz-extension://ext.test/";

/** In-memory stand-in for chrome.storage.session, holding a signed-in core session. */
function sessionArea(): StorageArea {
  const items = new Map<string, unknown>([
    [SESSION_KEY, { baseUrl: CORE_URL, token: "tok" }],
  ]);
  return {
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
}

describe("panel:courseConcepts", () => {
  /** A publish backend over a fake core whose regenerate preview is `preview`; `requested` lists the course ids asked. */
  function courseBackend(preview: RegeneratePreview) {
    const requested: number[] = [];
    // Only regeneratePreview is called here; the other courses members are not needed by this test.
    const courses = {
      regeneratePreview: async (courseId: number) => {
        requested.push(courseId);
        return preview;
      },
    } as unknown as CoursesApi;
    const client = fakeCoreClient({ courses });
    const backend = createPublishBackend({
      api: {} as ChromeLike,
      requireSession: async () => SESSION,
      clientFor: () => client,
    });
    return { backend, requested };
  }

  it("replies with the carried concepts then the dropped ones, without missing entries and without added", async () => {
    const { backend, requested } = courseBackend({
      carried: [
        { id: 1, label: "Routing", state: "new", mastery: 0.1 },
        { id: 2, label: "Ports", state: "learning", mastery: 0.5 },
        { id: 3, label: "", state: "missing", mastery: 0 },
      ],
      added: [{ id: 9, label: "Sockets", state: "new", mastery: 0.2 }],
      dropped: [
        { id: 4, label: "Framing", state: "known", mastery: 0.9 },
        { id: 5, label: "", state: "missing", mastery: 0 },
      ],
    });
    // The handler reads only courseConcepts, the one Backend member the publish backend (a Pick of Backend) holds.
    // A single downcast: Backend extends PublishBackend, so a type mismatch on a shared member still fails tsc.
    const reply = await handlePanelMessage(backend as Backend, {
      type: "panel:courseConcepts",
      courseId: 7,
    });
    expect(requested).toEqual([7]);
    expect(reply).toEqual({
      ok: true,
      data: [
        { id: 1, label: "Routing", state: "new", mastery: 0.1 },
        { id: 2, label: "Ports", state: "learning", mastery: 0.5 },
        { id: 4, label: "Framing", state: "known", mastery: 0.9 },
      ],
    });
  });
});

describe("panel goal messages", () => {
  /** A backend that records each goal call and answers with `reply`; `fail` makes every goal call reject. */
  function goalBackend(fail = false) {
    const calls: { method: string; args: unknown[] }[] = [];
    const answer = (method: string, args: unknown[]) => {
      calls.push({ method, args });
      return fail
        ? Promise.reject(new CoreHttpError(404, "track_not_found"))
        : Promise.resolve(method);
    };
    const backend = {
      goals: (...args: unknown[]) => answer("goals", args),
      createGoal: (...args: unknown[]) => answer("createGoal", args),
      setGoalDeadline: (...args: unknown[]) => answer("setGoalDeadline", args),
      trackGoals: (...args: unknown[]) => answer("trackGoals", args),
      goalSources: (...args: unknown[]) => answer("goalSources", args),
      addGoalSource: (...args: unknown[]) => answer("addGoalSource", args),
      createGoalList: (...args: unknown[]) => answer("createGoalList", args),
    } as unknown as Backend;
    return { backend, calls };
  }

  it("each goal message reaches its backend method with the ids and input from the message", async () => {
    const { backend, calls } = goalBackend();
    expect(
      await handlePanelMessage(backend, { type: "panel:goals", trackId: 4 }),
    ).toEqual({ ok: true, data: "goals" });
    expect(
      await handlePanelMessage(backend, {
        type: "panel:createGoal",
        trackId: 4,
        input: { name: "Fractions", deadline: null },
      }),
    ).toEqual({ ok: true, data: "createGoal" });
    expect(
      await handlePanelMessage(backend, {
        type: "panel:setGoalDeadline",
        trackId: 4,
        goalId: 21,
        deadline: "2027-03-01",
      }),
    ).toEqual({ ok: true, data: "setGoalDeadline" });
    expect(
      await handlePanelMessage(backend, {
        type: "panel:goalSources",
        trackId: 4,
        goalId: 21,
      }),
    ).toEqual({ ok: true, data: "goalSources" });
    expect(
      await handlePanelMessage(backend, {
        type: "panel:createGoalList",
        trackId: 4,
        goalId: 21,
        input: { name: "Missing" },
      }),
    ).toEqual({ ok: true, data: "createGoalList" });
    expect(
      await handlePanelMessage(backend, {
        type: "panel:trackGoals",
        trackIds: [4, 5],
      }),
    ).toEqual({ ok: true, data: "trackGoals" });
    expect(
      await handlePanelMessage(backend, {
        type: "panel:addGoalSource",
        trackId: 4,
        goalId: 21,
        input: { kind: "text", label: "Notes", body: "x" },
      }),
    ).toEqual({ ok: true, data: "addGoalSource" });
    expect(calls).toEqual([
      { method: "goals", args: [4] },
      {
        method: "createGoal",
        args: [4, { name: "Fractions", deadline: null }],
      },
      { method: "setGoalDeadline", args: [4, 21, "2027-03-01"] },
      { method: "goalSources", args: [4, 21] },
      { method: "createGoalList", args: [4, 21, { name: "Missing" }] },
      { method: "trackGoals", args: [[4, 5]] },
      {
        method: "addGoalSource",
        args: [4, 21, { kind: "text", label: "Notes", body: "x" }],
      },
    ]);
  });

  it("a goal call the core refuses replies with the refusal, not a throw", async () => {
    const { backend } = goalBackend(true);
    const refusal = {
      ok: false,
      error: "core answered HTTP 404",
      status: 404,
      code: "track_not_found",
    };
    expect(
      await handlePanelMessage(backend, { type: "panel:goals", trackId: 4 }),
    ).toEqual(refusal);
    expect(
      await handlePanelMessage(backend, {
        type: "panel:setGoalDeadline",
        trackId: 4,
        goalId: 21,
        deadline: null,
      }),
    ).toEqual(refusal);
    expect(
      await handlePanelMessage(backend, {
        type: "panel:goalSources",
        trackId: 4,
        goalId: 21,
      }),
    ).toEqual(refusal);
    expect(
      await handlePanelMessage(backend, {
        type: "panel:trackGoals",
        trackIds: [4],
      }),
    ).toEqual(refusal);
    expect(
      await handlePanelMessage(backend, {
        type: "panel:addGoalSource",
        trackId: 4,
        goalId: 21,
        input: { kind: "text", label: "Notes", body: "x" },
      }),
    ).toEqual(refusal);
  });

  it("accepts the goal messages as panel messages", () => {
    expect(isPanelMessage({ type: "panel:goals", trackId: 4 })).toBe(true);
    expect(
      isPanelMessage({
        type: "panel:createGoalList",
        trackId: 4,
        goalId: 21,
        input: { name: "x" },
      }),
    ).toBe(true);
    expect(isPanelMessage({ type: "panel:trackGoals", trackIds: [4, 5] })).toBe(
      true,
    );
    expect(
      isPanelMessage({
        type: "panel:addGoalSource",
        trackId: 4,
        goalId: 21,
        input: { kind: "text", label: "x", body: "y" },
      }),
    ).toBe(true);
  });

  it("a source read returns its rows as the reply data", async () => {
    const rows = [
      { id: 7, label: "Loops", topic: "Control", area: "Programming" },
    ];
    const calls: unknown[][] = [];
    const backend = {
      readTrackSource: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve(rows);
      },
    } as unknown as Backend;
    const reply = await handlePanelMessage(backend, {
      type: "panel:readTrackSource",
      trackId: 4,
      body: "page text",
    });
    expect(calls).toEqual([[4, "page text"]]);
    expect(reply).toEqual({ ok: true, data: rows });
  });

  it("a source read the core refuses replies with the reason code", async () => {
    const backend = {
      readTrackSource: () =>
        Promise.reject(new CoreHttpError(502, "parse_error")),
    } as unknown as Backend;
    const reply = await handlePanelMessage(backend, {
      type: "panel:readTrackSource",
      trackId: 4,
      body: "x",
    });
    expect(reply).toEqual({
      ok: false,
      error: "core answered HTTP 502",
      status: 502,
      code: "parse_error",
    });
  });

  it("accepts the source read message as a panel message", () => {
    expect(
      isPanelMessage({ type: "panel:readTrackSource", trackId: 4, body: "x" }),
    ).toBe(true);
  });
});

describe("fallback panel tab per window", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Fake Firefox: sidebarAction.open rejects as it does outside a user input handler, so every card click
   * takes the fallback. `updateRejects` makes the focus call fail, as it does for a closed tab.
   */
  function fallbackChrome(options: { updateRejects?: boolean } = {}) {
    let messageListener:
      | ((
          message: unknown,
          sender: unknown,
          sendResponse: (response: unknown) => void,
        ) => boolean | void)
      | undefined;
    const errors: unknown[][] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args);
    });
    const create = vi.fn(
      async (_properties: { url: string; windowId?: number }) => ({
        id: PANEL_TAB,
      }),
    );
    const update = vi.fn(
      async (_tabId: number, _properties: { active: boolean }) => {
        if (options.updateRejects === true) throw new Error("No tab with id");
        return undefined;
      },
    );
    const api = {
      action: { onClicked: { addListener: () => undefined } },
      sidebarAction: {
        open: () =>
          Promise.reject(
            new Error(
              "sidebarAction.open may only be called from a user input handler",
            ),
          ),
      },
      tabs: {
        query: vi.fn(async () => []),
        sendMessage: vi.fn(async () => undefined),
        create,
        update,
        onUpdated: { addListener: () => undefined },
      },
      runtime: {
        onMessage: {
          addListener(
            listener: (
              message: unknown,
              sender: unknown,
              sendResponse: (response: unknown) => void,
            ) => boolean | void,
          ) {
            messageListener = listener;
          },
        },
        sendMessage: vi.fn(async () => undefined),
        getURL: (path: string) => `${PANEL_ORIGIN}${path}`,
      },
      scripting: {
        registerContentScripts: vi.fn(),
        unregisterContentScripts: vi.fn(),
      },
    } as unknown as ChromeLike;
    wireBackground(api, {} as Backend);
    return {
      create,
      update,
      errors,
      click: (windowId: number, tabId: number, active = true) =>
        messageListener?.(
          { type: "card:openPanel" },
          { tab: { id: tabId, windowId, active } },
          () => undefined,
        ),
    };
  }

  /** True once the inactive-tab log line has been written (it follows the rejected open). */
  function inactiveLogged(errors: unknown[][]): boolean {
    return errors.some((args) => String(args[0]).includes("not active"));
  }

  it("a card click from an inactive tab creates no panel tab when none exists yet", async () => {
    const chrome = fallbackChrome();
    chrome.click(4, TAB, false);
    await vi.waitFor(() => expect(inactiveLogged(chrome.errors)).toBe(true));
    expect(chrome.create).not.toHaveBeenCalled();
    expect(chrome.update).not.toHaveBeenCalled();
  });

  it("after an active click created a panel tab, a card click from an inactive tab neither focuses nor creates", async () => {
    const chrome = fallbackChrome();
    chrome.click(4, TAB, true);
    await vi.waitFor(() => expect(chrome.create).toHaveBeenCalledOnce());
    chrome.click(4, TAB, false);
    await vi.waitFor(() => expect(inactiveLogged(chrome.errors)).toBe(true));
    expect(chrome.create).toHaveBeenCalledOnce();
    expect(chrome.update).not.toHaveBeenCalled();
  });

  it("two card clicks sent without waiting open one panel tab, and a later click focuses that tab", async () => {
    const chrome = fallbackChrome();
    chrome.click(4, TAB);
    chrome.click(4, TAB);
    await vi.waitFor(() =>
      expect(chrome.update).toHaveBeenCalledWith(PANEL_TAB, { active: true }),
    );
    expect(chrome.create).toHaveBeenCalledOnce();
    expect(chrome.create).toHaveBeenCalledWith({
      url: `${PANEL_ORIGIN}sidepanel.html`,
      windowId: 4,
    });
    chrome.click(4, TAB);
    await vi.waitFor(() => expect(chrome.update).toHaveBeenCalledTimes(2));
    expect(chrome.create).toHaveBeenCalledOnce();
  });

  it("after a rejected focus call (the panel tab is closed) a new panel tab is created", async () => {
    const chrome = fallbackChrome({ updateRejects: true });
    chrome.click(4, TAB);
    await vi.waitFor(() => expect(chrome.create).toHaveBeenCalledTimes(1));
    chrome.click(4, TAB);
    await vi.waitFor(() => expect(chrome.create).toHaveBeenCalledTimes(2));
    expect(chrome.update).toHaveBeenCalledOnce();
  });
});

describe("fallback panel tab acts on the page it came from", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /**
   * Fake browser with a fallback panel tab (PANEL_TAB) opened from the page TAB. `active` is the tab
   * tabs.query reports; `sourceClosed` makes tabs.get reject, as it does for a closed tab.
   */
  async function panelChrome(options: {
    active: { id?: number; url?: string };
    sourceClosed?: boolean;
  }) {
    const sendMessage = vi.fn(
      async (_tabId: number, _message: unknown): Promise<unknown> => ({
        blocks: PAGE_BLOCKS,
      }),
    );
    const permissionRequest = vi.fn(
      async (_request: { origins: string[] }) => true,
    );
    const api = {
      tabs: {
        query: vi.fn(async () => [options.active]),
        get: vi.fn(async (tabId: number) => {
          if (options.sourceClosed === true) throw new Error("No tab with id");
          return { id: tabId, url: PAGE_URL };
        }),
        sendMessage,
        create: vi.fn(async () => ({ id: PANEL_TAB })),
        onUpdated: { addListener: () => undefined },
      },
      runtime: {
        onMessage: { addListener: () => undefined },
        sendMessage: vi.fn(async () => undefined),
        getURL: (path: string) => `${PANEL_ORIGIN}${path}`,
      },
      permissions: { request: permissionRequest },
    } as unknown as ChromeLike & SiteGrantApi;
    // The record of the fallback tab: the panel was opened from TAB in window 4.
    await openFallbackPanel(api, 4, TAB);
    return { api, sendMessage, permissionRequest };
  }

  it("scan and scanConcepts send the scan message to the source tab while the panel tab is active", async () => {
    const { api, sendMessage } = await panelChrome({
      active: { id: PANEL_TAB, url: `${PANEL_ORIGIN}sidepanel.html` },
    });
    const backend = createBackend(api, sessionArea(), (() =>
      Promise.reject(new Error("offline"))) as unknown as typeof fetch);
    await backend.scan().catch(() => undefined);
    expect(sendMessage).toHaveBeenCalledWith(TAB, { type: "scan" });
    sendMessage.mockClear();
    await backend.scanConcepts().catch(() => undefined);
    expect(sendMessage).toHaveBeenCalledWith(TAB, { type: "scan", explicit: true });
    expect(sendMessage).not.toHaveBeenCalledWith(PANEL_TAB, expect.anything());
  });

  it("requestActiveSite returns the origin of the source page while the panel tab is active", async () => {
    const { api, permissionRequest } = await panelChrome({
      active: { id: PANEL_TAB },
    });
    await expect(requestActiveSite(api)).resolves.toBe("https://ex.test");
    expect(permissionRequest).toHaveBeenCalledWith({
      origins: ["https://ex.test/*"],
    });
  });

  it("with the source tab closed, scan rejects with no active tab", async () => {
    const { api, sendMessage } = await panelChrome({
      active: { id: PANEL_TAB, url: `${PANEL_ORIGIN}sidepanel.html` },
      sourceClosed: true,
    });
    const backend = createBackend(api, sessionArea(), (() =>
      Promise.reject(new Error("offline"))) as unknown as typeof fetch);
    await expect(backend.scan()).rejects.toThrow("no active tab");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("with a normal active tab, scan sends the scan message to that tab", async () => {
    const { api, sendMessage } = await panelChrome({
      active: { id: 3, url: PAGE_URL },
    });
    const backend = createBackend(api, sessionArea(), (() =>
      Promise.reject(new Error("offline"))) as unknown as typeof fetch);
    await backend.scan().catch(() => undefined);
    expect(sendMessage).toHaveBeenCalledWith(3, { type: "scan" });
  });
});
