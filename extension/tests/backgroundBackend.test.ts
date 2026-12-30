import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackend, endScanReport, reportChunks, runningScanCancels, shownHighlights } from "../src/backgroundBackend";
import { pageKeyOf } from "../src/backgroundRescan";
import { SCAN_CANCELLED } from "../src/config";
import type { ChromeLike } from "../src/messages";
import type { ConceptMark, ReviewConcept } from "../src/coreClientTypes";
import { createSignInBackend } from "../src/backgroundBackendSignIn";
import type { CoreClient } from "../src/coreClient";
import { ExamModeFlag } from "../src/examMode";
import type { OidcSession } from "../src/oidcAuth";
import { createScannedPageStore } from "../src/scannedPages";
import { createScanStateStore } from "../src/scanStateStore";
import { LAST_SCAN_USE_STORAGE_KEY } from "../src/scanUsage";
import { type StorageArea, TokenStore } from "../src/tokenStore";

const BASE_URL = "https://core.test";
const PAGE_URL = "https://ex.test/lesson";
const SESSION_KEY = "kata.session";
const TAB = 7;
const PAGE_BLOCKS = [
  { id: "b1", text: "The TCP handshake has three steps." },
  { id: "b2", text: "Call 555-0100." },
];

/** In-memory stand-in for chrome.storage.local. */
function memoryArea(initial: Record<string, unknown>): StorageArea {
  const items = new Map<string, unknown>(Object.entries(initial));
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/**
 * Fake core: the classification is stored, every extract job answers with the blocks it was sent. The status
 * of job `holdJob` answers only once `release` resolves, so the scan stays open after its first chunk.
 */
function coreFetch(release: Promise<void>, holdJob: number) {
  const outputs = new Map<number, unknown>();
  let jobs = 0;
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "POST" && url === `${BASE_URL}/jobs`) {
      const body = JSON.parse(String(init?.body)) as { payload: string };
      const payload = JSON.parse(body.payload) as { blocks: { id: number }[] };
      jobs += 1;
      outputs.set(jobs, {
        area_id: 3,
        topic_id: 7,
        blocks: payload.blocks.map((block) => ({
          blockId: block.id,
          concepts: [],
        })),
      });
      return json({ id: jobs });
    }
    const status = /\/jobs\/(\d+)$/.exec(url);
    if (method === "GET" && status) {
      const id = Number(status[1]);
      if (id === holdJob) await release;
      return json({
        status: "done",
        topic: null,
        known: null,
        output: outputs.get(id),
      });
    }
    if (method === "GET" && url.includes("/scan/classification")) {
      return json({
        area_id: 3,
        topic_id: 7,
        area: "Networking",
        topic: "Transport",
        candidates: [],
      });
    }
    return json({ detail: "not in fake" }, 404);
  });
}

describe("reportChunks", () => {
  it("sends each chunk's scan:progress to the tab's content script as well as the runtime", () => {
    const tabMessages: unknown[] = [];
    const runtimeMessages: unknown[] = [];
    const api = {
      tabs: {
        sendMessage(_tabId: number, message: unknown) {
          tabMessages.push(message);
          return Promise.resolve(undefined);
        },
      },
      runtime: {
        sendMessage(message: unknown) {
          runtimeMessages.push(message);
          return Promise.resolve(undefined);
        },
      },
    } as unknown as ChromeLike;
    const report = reportChunks(api, TAB);
    try {
      report({ chunkId: 3, state: "running", index: 2, total: 5, provider: "local", model: "m1" });
    } finally {
      endScanReport(report);
    }
    // The scan run's id: one per reporter, the same on every event it sends.
    const progress = {
      type: "scan:progress",
      scanId: expect.any(String),
      chunkId: 3,
      state: "running",
      index: 2,
      total: 5,
      provider: "local",
      model: "m1",
      failedCode: undefined,
      failedDetail: undefined,
    };
    expect(tabMessages).toEqual([progress]);
    expect(runtimeMessages).toEqual([progress]);
  });
});

describe("scanConcepts over a fake tab", () => {
  it("sends scan:progress and each done chunk's highlight before the scan promise resolves", async () => {
    let releaseSecond!: () => void;
    const hold = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let onFirstHighlight!: () => void;
    const firstHighlight = new Promise<void>((resolve) => {
      onFirstHighlight = resolve;
    });
    const progress: { chunkId: number; state: string }[] = [];
    const highlights: string[][] = [];
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage(
          _tabId: number,
          message: { type: string; results?: { blockId: string }[] },
        ) {
          if (message.type === "scan")
            return Promise.resolve({ url: PAGE_URL, blocks: PAGE_BLOCKS });
          if (message.type === "highlight") {
            highlights.push(
              (message.results ?? []).map((item) => item.blockId),
            );
            onFirstHighlight();
          }
          return Promise.resolve(undefined);
        },
      },
      runtime: {
        sendMessage(message: { chunkId: number; state: string }) {
          progress.push({ chunkId: message.chunkId, state: message.state });
          return Promise.resolve(undefined);
        },
      },
    } as unknown as ChromeLike;
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
    });
    const backend = createBackend(
      api,
      area,
      coreFetch(hold, 2) as unknown as typeof fetch,
    );
    let settled = false;
    const scan = backend.scanConcepts().then((result) => {
      settled = true;
      return result;
    });
    try {
      await firstHighlight;
      expect(settled).toBe(false);
      expect(progress).toContainEqual({ chunkId: 0, state: "done" });
      expect(highlights).toEqual([["b1"]]);
      releaseSecond();
      const result = await scan;
      expect("error" in result).toBe(false);
      expect(highlights).toEqual([["b1"], ["b1", "b2"]]);
    } finally {
      releaseSecond();
      backend.tabNavigated(TAB);
    }
  });

  it("a Stop during the page read ends the scan as cancelled, with no core request and no report", async () => {
    let releaseRead!: () => void;
    const readHeld = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let onReadStarted!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      onReadStarted = resolve;
    });
    const controller = new AbortController();
    const progress: unknown[] = [];
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage(_tabId: number, message: { type: string }) {
          if (message.type !== "scan") return Promise.resolve(undefined);
          onReadStarted();
          return readHeld.then(() => ({ url: PAGE_URL, blocks: PAGE_BLOCKS }));
        },
      },
      runtime: {
        sendMessage(message: unknown) {
          progress.push(message);
          return Promise.resolve(undefined);
        },
      },
    } as unknown as ChromeLike;
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
    });
    const core = coreFetch(Promise.resolve(), 0);
    const backend = createBackend(api, area, core as unknown as typeof fetch);
    try {
      const scan = backend.scanConcepts(controller.signal);
      await readStarted;
      controller.abort();
      releaseRead();
      const result = await scan;
      expect(result).toEqual({ error: SCAN_CANCELLED, cancelled: true });
      expect(
        core.mock.calls.some(
          ([input, init]) =>
            init?.method === "POST" && String(input) === `${BASE_URL}/jobs`,
        ),
      ).toBe(false);
      expect(progress).toEqual([]);
    } finally {
      releaseRead();
      backend.tabNavigated(TAB);
    }
  });

  it("sends an empty highlight when a scan has no done chunk", async () => {
    const highlights: { blockId: string }[][] = [];
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage(
          _tabId: number,
          message: { type: string; results?: { blockId: string }[] },
        ) {
          if (message.type === "scan")
            return Promise.resolve({ url: PAGE_URL, blocks: PAGE_BLOCKS });
          if (message.type === "highlight") highlights.push(message.results ?? []);
          return Promise.resolve(undefined);
        },
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
    });
    // Every extract job fails, so no chunk ends done.
    const failingCore = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === `${BASE_URL}/jobs`) return json({ id: 1 });
      if (method === "GET" && /\/jobs\/\d+$/.test(url))
        return json({ status: "failed", topic: null, known: null, output: undefined });
      if (method === "GET" && url.includes("/scan/classification")) {
        return json({
          area_id: 3,
          topic_id: 7,
          area: "Networking",
          topic: "Transport",
          candidates: [],
        });
      }
      return json({ detail: "not in fake" }, 404);
    });
    const backend = createBackend(api, area, failingCore as unknown as typeof fetch);
    try {
      const result = await backend.scanConcepts();
      expect("error" in result).toBe(false);
      expect(highlights).toEqual([[]]);
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("a late url event for the scanned page keeps the retry working", async () => {
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage(_tabId: number, message: { type: string }) {
          if (message.type === "scan") return Promise.resolve({ url: PAGE_URL, blocks: PAGE_BLOCKS });
          return Promise.resolve(undefined);
        },
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
    });
    // Every extract job fails, so the scan ends with no done chunk and the retry has a watched scan to run.
    const failingCore = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === `${BASE_URL}/jobs`) return json({ id: 1 });
      if (method === "GET" && /\/jobs\/\d+$/.test(url))
        return json({ status: "failed", topic: null, known: null, output: undefined });
      if (method === "GET" && url.includes("/scan/classification")) {
        return json({ area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] });
      }
      return json({ detail: "not in fake" }, 404);
    });
    const backend = createBackend(api, area, failingCore as unknown as typeof fetch);
    try {
      await backend.scanConcepts();
      backend.tabNavigated(TAB, PAGE_URL);
      backend.tabNavigated(TAB, `${PAGE_URL}#part-2`);
      const retry = await backend.retryScanChunk(0);
      expect("error" in retry).toBe(false);
    } finally {
      backend.tabNavigated(TAB);
    }
  });
});

describe("auto-scan of listed sites", () => {
  const SITES_KEY = "kata.autoScanSites";
  const LISTED_ORIGIN = "https://ex.test";

  /** A fake tab that counts the page-block requests; the core answers every call with 404. */
  function autoScanFixture(sites: string[], pageUrl: string = PAGE_URL) {
    const asked: number[] = [];
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: pageUrl }]),
        sendMessage(_tabId: number, message: { type: string }) {
          if (message.type === "scan") {
            asked.push(TAB);
            return Promise.resolve({ url: PAGE_URL, blocks: PAGE_BLOCKS });
          }
          return Promise.resolve(undefined);
        },
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const core = vi.fn(async () => json({ detail: "not in fake" }, 404));
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
      [SITES_KEY]: sites,
    });
    const backend = createBackend(api, area, core as unknown as typeof fetch);
    return { asked, core, area, backend };
  }

  it("scans a page whose origin is in the auto-scan list", async () => {
    const { asked, backend } = autoScanFixture([LISTED_ORIGIN]);
    try {
      await backend.autoScanPage(TAB, PAGE_URL);
      expect(asked).toEqual([TAB]);
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("never scans a page whose origin is not in the auto-scan list", async () => {
    const { asked, core, backend } = autoScanFixture([LISTED_ORIGIN]);
    await backend.autoScanPage(TAB, "https://other.test/lesson");
    expect(asked).toEqual([]);
    expect(core).not.toHaveBeenCalled();
  });

  it("a failed auto-scan of another tab leaves the rescan of the watched tab running", async () => {
    const OTHER_TAB = 8;
    const sent: { tabId: number; type: string }[] = [];
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage(tabId: number, message: { type: string }) {
          sent.push({ tabId, type: message.type });
          // The other tab's page gives no blocks, so its scan fails.
          if (message.type === "scan") return Promise.resolve(tabId === OTHER_TAB ? {} : { url: PAGE_URL, blocks: PAGE_BLOCKS });
          return Promise.resolve(undefined);
        },
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
      [SITES_KEY]: [LISTED_ORIGIN],
    });
    // Every extract job fails, so the scan of the watched tab succeeds with no done chunk.
    const failingCore = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === `${BASE_URL}/jobs`) return json({ id: 1 });
      if (method === "GET" && /\/jobs\/\d+$/.test(url))
        return json({ status: "failed", topic: null, known: null, output: undefined });
      if (method === "GET" && url.includes("/scan/classification")) {
        return json({ area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] });
      }
      return json({ detail: "not in fake" }, 404);
    });
    const backend = createBackend(api, area, failingCore as unknown as typeof fetch);
    try {
      await backend.scanConcepts();
      expect(sent).toContainEqual({ tabId: TAB, type: "watch" });
      sent.length = 0;
      await backend.autoScanPage(OTHER_TAB, "https://ex.test/other");
      expect(sent).toContainEqual({ tabId: OTHER_TAB, type: "scan" });
      expect(sent).not.toContainEqual({ tabId: TAB, type: "unwatch" });
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("adds the granted origin to the list once", async () => {
    const { area, backend } = autoScanFixture([]);
    await backend.addCurrentSite(LISTED_ORIGIN);
    await backend.addCurrentSite(LISTED_ORIGIN);
    expect(await area.get(SITES_KEY)).toEqual({ [SITES_KEY]: [LISTED_ORIGIN] });
  });

  it("refuses a granted value that is not a web origin and leaves the list empty", async () => {
    const { area, backend } = autoScanFixture([]);
    await expect(backend.addCurrentSite("chrome://settings")).rejects.toThrow("page has no usable URL");
    expect(await area.get(SITES_KEY)).toEqual({ [SITES_KEY]: [] });
  });
});

describe("pagePick of the active page", () => {
  /** A fake window with one active tab; the page answers `scan` with the given blocks. */
  function pickFixture(blocks: { id: string; text: string }[], tabs: { id: number; url: string }[] = [{ id: TAB, url: `${PAGE_URL}?token=abc#part` }]) {
    const api = {
      tabs: {
        query: () => Promise.resolve(tabs),
        sendMessage(_tabId: number, message: { type: string }) {
          return Promise.resolve(message.type === "scan" ? { url: `${PAGE_URL}?token=abc#part`, blocks } : undefined);
        },
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const core = vi.fn(async () => json({ detail: "not in fake" }, 404));
    return createBackend(api, memoryArea({}), core as unknown as typeof fetch);
  }

  it("joins the block texts with a blank line and returns the url without query or fragment", async () => {
    const backend = pickFixture([
      { id: "b1", text: "First block." },
      { id: "b2", text: "Second block." },
    ]);
    expect(await backend.pagePick()).toEqual({ url: PAGE_URL, text: "First block.\n\nSecond block.",
      secretBlocks: 0 });
  });

  it("cuts the joined text to 200000 characters", async () => {
    const backend = pickFixture([
      { id: "b1", text: "a".repeat(150000) },
      { id: "b2", text: "b".repeat(150000) },
    ]);
    const picked = await backend.pagePick();
    if (!("text" in picked)) throw new Error(`unexpected refusal ${picked.refusal}`);
    expect(picked.text.length).toBe(200000);
    expect(picked.text.startsWith("a".repeat(150000))).toBe(true);
  });

  it("rejects when the active page gave no blocks", async () => {
    const backend = pickFixture([]);
    await expect(backend.pagePick()).rejects.toThrow("page has no text blocks");
  });

  it("rejects when there is no active tab", async () => {
    const backend = pickFixture([{ id: "b1", text: "Text." }], []);
    await expect(backend.pagePick()).rejects.toThrow("no active tab");
  });
});

const REVIEW_MARKS: ConceptMark[] = [
  { concept_id: 1, label: "Alpha", state: "known", evidence: "", created_at: "", updated_at: "" },
  { concept_id: 2, label: "Beta", state: "learning", evidence: "", created_at: "", updated_at: "" },
  { concept_id: 3, label: "Gamma", state: "new", evidence: "", created_at: "", updated_at: "" },
];

/** Fake core for review(): the marks, and the core's concept list from `ordered` (already without ignored concepts). */
function reviewFetch(ordered: ReviewConcept[]) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === `${BASE_URL}/concepts/marks`) return json(REVIEW_MARKS);
    if (url.startsWith(`${BASE_URL}/v1/review/concepts`)) return json(ordered);
    return json({ detail: "not in fake" }, 404);
  });
}

describe("tab navigation of a watched scan", () => {
  /** A scanned tab on PAGE_URL whose extract jobs all fail; the scan is watched after it ends. */
  async function watchedScan() {
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage(_tabId: number, message: { type: string }) {
          if (message.type === "scan") return Promise.resolve({ url: PAGE_URL, blocks: PAGE_BLOCKS });
          return Promise.resolve(undefined);
        },
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
    });
    const failingCore = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && url === `${BASE_URL}/jobs`) return json({ id: 1 });
      if (method === "GET" && /\/jobs\/\d+$/.test(url))
        return json({ status: "failed", topic: null, known: null, output: undefined });
      if (method === "GET" && url.includes("/scan/classification")) {
        return json({ area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] });
      }
      return json({ detail: "not in fake" }, 404);
    });
    const backend = createBackend(api, area, failingCore as unknown as typeof fetch);
    await backend.scanConcepts();
    return backend;
  }

  it("a change to another page stops the watch, so the retry finds no scan", async () => {
    const backend = await watchedScan();
    try {
      backend.tabNavigated(TAB, "https://ex.test/other");
      expect(await backend.retryScanChunk(0)).toEqual({ error: "no scan to retry" });
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("a change to the same page with another fragment keeps the watch", async () => {
    const backend = await watchedScan();
    try {
      backend.tabNavigated(TAB, `${PAGE_URL}#other`);
      expect("error" in (await backend.retryScanChunk(0))).toBe(false);
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("an unparsable url counts as another page and stops the watch", async () => {
    const backend = await watchedScan();
    try {
      backend.tabNavigated(TAB, "not a url");
      expect(await backend.retryScanChunk(0)).toEqual({ error: "no scan to retry" });
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("a navigation without a url stops the watch", async () => {
    const backend = await watchedScan();
    try {
      backend.tabNavigated(TAB);
      expect(await backend.retryScanChunk(0)).toEqual({ error: "no scan to retry" });
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("a change to another tab keeps the watch", async () => {
    const backend = await watchedScan();
    try {
      backend.tabNavigated(TAB + 1, "https://ex.test/other");
      expect("error" in (await backend.retryScanChunk(0))).toBe(false);
    } finally {
      backend.tabNavigated(TAB);
    }
  });
});

describe("review", () => {
  const reviewApi = { tabs: { query: () => Promise.resolve([]) } } as unknown as ChromeLike;

  it("orders the rows by the core's concept order and sends the sort and order", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const core = reviewFetch([
      { concept_id: 3, label: "Gamma", state: "new", added_at: "", last_viewed_at: null, relevance: 0 },
      { concept_id: 1, label: "Alpha", state: "known", added_at: "", last_viewed_at: null, relevance: 0 },
    ]);
    const backend = createBackend(reviewApi, area, core as unknown as typeof fetch);
    const rows = await backend.review({ sort: "added", order: "desc" });
    expect(rows.map((row) => row.conceptId)).toEqual([3, 1]);
    const reviewCall = core.mock.calls
      .map(([input]) => new URL(String(input)))
      .find((url) => url.pathname === "/v1/review/concepts");
    expect(reviewCall?.searchParams.get("sort")).toBe("added");
    expect(reviewCall?.searchParams.get("order")).toBe("desc");
  });

  it("sends the default sort and order when no choice is given", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const core = reviewFetch([]);
    const backend = createBackend(reviewApi, area, core as unknown as typeof fetch);
    await backend.review();
    const reviewCall = core.mock.calls
      .map(([input]) => new URL(String(input)))
      .find((url) => url.pathname === "/v1/review/concepts");
    expect(reviewCall?.searchParams.get("sort")).toBe("name");
    expect(reviewCall?.searchParams.get("order")).toBe("asc");
  });

  it("lists an unmarked scanned concept with a null state and no evidence", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const core = reviewFetch([
      { concept_id: 9, label: "Retrieved", state: "learning", added_at: "", last_viewed_at: null, relevance: 0 },
    ]);
    const backend = createBackend(reviewApi, area, core as unknown as typeof fetch);
    const rows = await backend.review();
    expect(rows).toEqual([{ conceptId: 9, label: "Retrieved", state: null, evidence: "", area: undefined, onPage: false }]);
  });

  it("leaves out an ignored concept the core does not list, even when it has a mark", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const core = reviewFetch([
      { concept_id: 1, label: "Alpha", state: "known", added_at: "", last_viewed_at: null, relevance: 0 },
    ]);
    const backend = createBackend(reviewApi, area, core as unknown as typeof fetch);
    const rows = await backend.review();
    expect(rows.map((row) => row.conceptId)).toEqual([1]);
  });

  it("takes the evidence and state of a concept from its mark", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const marked: ConceptMark = { ...REVIEW_MARKS[1], evidence: "doc-a, doc-b" };
    const core = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${BASE_URL}/concepts/marks`) return json([marked]);
      if (url.startsWith(`${BASE_URL}/v1/review/concepts`)) {
        return json([{ concept_id: 2, label: "Beta", state: "learning", added_at: "", last_viewed_at: null, relevance: 0 }]);
      }
      return json({ detail: "not in fake" }, 404);
    });
    const backend = createBackend(reviewApi, area, core as unknown as typeof fetch);
    const rows = await backend.review();
    expect(rows).toEqual([expect.objectContaining({ conceptId: 2, state: "learning", evidence: "doc-a, doc-b" })]);
  });

  it("rejects when a concept mark has a state the core may not send, naming the value", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const core = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === `${BASE_URL}/concepts/marks`) {
        return json([{ ...REVIEW_MARKS[0], state: "bogus" }]);
      }
      if (String(input).startsWith(`${BASE_URL}/v1/review/concepts`)) {
        return json([{ concept_id: 1, label: "Alpha", state: "known", added_at: "", last_viewed_at: null, relevance: 0 }]);
      }
      return json({ detail: "not in fake" }, 404);
    });
    const backend = createBackend(reviewApi, area, core as unknown as typeof fetch);
    await expect(backend.review()).rejects.toThrow('Unexpected concept mark state "bogus" from the core');
  });
});

/** Fake core for the scan path: the cached classification, and one extract job that runs for `runMs`. */
function slowExtractFetch(runMs: number, usage?: unknown) {
  let extractJobs = 0;
  const startedAt = new Map<number, number>();
  const outputs = new Map<number, unknown>();
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "POST" && url === `${BASE_URL}/jobs`) {
      const body = JSON.parse(String(init?.body)) as { payload: string };
      const payload = JSON.parse(body.payload) as { blocks?: { id: number }[]; };
      if (payload.blocks === undefined) return json({ id: 1 });
      extractJobs += 1;
      startedAt.set(2, Date.now());
      outputs.set(2, {
        area_id: 3,
        topic_id: 7,
        blocks: payload.blocks.map((block) => ({ blockId: block.id, concepts: [] })),
        ...(usage === undefined ? {} : { usage }),
      });
      return json({ id: 2 });
    }
    const status = /\/jobs\/(\d+)$/.exec(url);
    if (method === "GET" && status) {
      const id = Number(status[1]);
      const start = startedAt.get(id) ?? Date.now();
      if (Date.now() - start < runMs) return json({ status: "running", topic: null, known: null });
      return json({ status: "done", topic: null, known: null, output: outputs.get(id) });
    }
    if (method === "GET" && url.includes("/scan/classification")) {
      return json({ area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] });
    }
    return json({ detail: "not in fake" }, 404);
  });
  return { fetchImpl, extractJobs: () => extractJobs };
}

describe("scanConcepts waits for a slow extract job", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a 45 s extract job is waited for on the scan path: one extract job, chunk done", async () => {
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage: (_tabId: number, message: { type: string }) =>
          Promise.resolve(message.type === "scan" ? { url: PAGE_URL, blocks: PAGE_BLOCKS.slice(0, 1) } : undefined),
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const core = slowExtractFetch(45_000);
    const backend = createBackend(api, area, core.fetchImpl as unknown as typeof fetch);
    try {
      const scan = backend.scanConcepts();
      await vi.advanceTimersByTimeAsync(50_000);
      const result = await scan;
      if (!("chunks" in result)) throw new Error(`unexpected error ${result.error}`);
      expect(result.chunks).toEqual([{ chunkId: 0, state: "done" }]);
      expect(core.extractJobs()).toBe(1);
    } finally {
      backend.tabNavigated(TAB);
    }
  });
});

describe("page read of the panel entry points", () => {
  const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";
  const CLEAN_BLOCK = { id: "c1", text: "A plain sentence about transport." };
  const SECRET_BLOCK = { id: "s1", text: `key ${AWS_KEY} here` };

  /** A backend whose only tab answers `scan` with `reply`; the tab's address is hidden when `url` is undefined. */
  function backendWithPage(reply: () => Promise<unknown>, url: string | undefined) {
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url }]),
        sendMessage: (_tabId: number, message: { type: string }) =>
          message.type === "scan" ? reply() : Promise.resolve(undefined),
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    return createBackend(api, memoryArea({}), vi.fn(async () => json({}, 500)) as unknown as typeof fetch);
  }

  it("pagePick leaves the secret block out of its text and counts it", async () => {
    const backend = backendWithPage(
      () =>
        Promise.resolve({
          url: PAGE_URL,
          title: "Lesson",
          blocks: [CLEAN_BLOCK, SECRET_BLOCK],
        }),
      PAGE_URL,
    );
    expect(await backend.pagePick()).toEqual({
      url: PAGE_URL,
      text: CLEAN_BLOCK.text,
      secretBlocks: 1,
    });
  });

  it("pagePick resolves with the refusal the page reports", async () => {
    const backend = backendWithPage(() => Promise.resolve({ url: PAGE_URL, blocks: [], refusal: "pdf" }), PAGE_URL);
    expect(await backend.pagePick()).toEqual({ refusal: "pdf" });
  });

  it("pagePick refuses a tab with no content script as browser_page", async () => {
    const backend = backendWithPage(() => Promise.reject(new Error("Receiving end does not exist")), PAGE_URL);
    expect(await backend.pagePick()).toEqual({ refusal: "browser_page" });
  });

  it("scanPage refuses a pdf before the first core request", async () => {
    const core = vi.fn(async () => json({}, 500));
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage: (_tabId: number, message: { type: string }) =>
          message.type === "scan" ? Promise.resolve({ url: PAGE_URL, title: "", blocks: [], refusal: "pdf" }) : Promise.resolve(undefined),
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const backend = createBackend(api, memoryArea({}), core as unknown as typeof fetch);
    await expect(backend.scanPage()).rejects.toThrow("page cannot be scanned: pdf");
    expect(core).not.toHaveBeenCalled();
  });

  it("pagePick works from the address the page reports when the tab address is hidden", async () => {
    const backend = backendWithPage(() => Promise.resolve({ url: PAGE_URL, title: "Lesson", blocks: [CLEAN_BLOCK] }), undefined);
    expect(await backend.pagePick()).toEqual({ url: PAGE_URL, text: CLEAN_BLOCK.text, secretBlocks: 0 });
  });

  it("scanPage reads a near-empty page the panel scanned, so its graph read is not refused", async () => {
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage: (
          _tabId: number,
          message: { type: string; explicit?: boolean },
        ) => {
          if (message.type !== "scan") return Promise.resolve(undefined);
          // The content script answers near_empty unless the scan is explicit, as readPage asks it.
          return Promise.resolve(
            message.explicit === true
              ? { url: PAGE_URL, title: "Lesson", blocks: [CLEAN_BLOCK] }
              : { url: PAGE_URL, blocks: [], refusal: "near_empty" },
          );
        },
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const backend = createBackend(
      api,
      memoryArea({}),
      vi.fn(async () => json({}, 500)) as unknown as typeof fetch,
    );
    expect((await backend.scanPage()).pageKey).toBe(PAGE_URL);
  });

  it("scanPage works from the address the page reports when the tab address is hidden", async () => {
    const backend = backendWithPage(
      () =>
        Promise.resolve({
          url: PAGE_URL,
          title: "Lesson",
          blocks: [CLEAN_BLOCK],
        }),
      undefined,
    );
    expect(await backend.scanPage()).toEqual({
      pageKey: PAGE_URL,
      url: PAGE_URL,
      title: "Lesson",
      text: CLEAN_BLOCK.text,
      secretBlocks: 0,
    });
  });
});

describe("every scan entry point over one page read", () => {
  const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";
  const CLEAN = { id: "c1", text: "A plain sentence about transport." };
  const SECRET = { id: "s1", text: `key ${AWS_KEY} here` };
  const SITES_KEY = "kata.autoScanSites";
  const DEBOUNCE_MS = 1500;

  /** The `scan` reply a test changes between calls. */
  interface FakeReply {
    url: string;
    blocks: { id: string; text: string }[];
    refusal?: string;
  }

  /** A one-tab fixture whose jobs fail until `control.jobsFail` is set false; the tab address is hidden when `tabUrl` is undefined. */
  function fixture(reply: FakeReply | ((explicit: boolean) => FakeReply), ...tabUrl: [(string | undefined)?]) {
    const page = { reply };
    const control = { jobsFail: true };
    const outputs = new Map<number, unknown>();
    const url = tabUrl.length === 0 ? PAGE_URL : tabUrl[0];
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url }]),
        sendMessage: (_tabId: number, message: { type: string; explicit?: boolean }) =>
          Promise.resolve(
            message.type !== "scan" ? undefined : typeof page.reply === "function" ? page.reply(message.explicit === true) : page.reply,
          ),
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
    } as unknown as ChromeLike;
    const core = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = String(input);
      const method = init?.method ?? "GET";
      if (method === "POST" && request === `${BASE_URL}/jobs`) {
        const body = JSON.parse(String(init?.body)) as { payload: string };
        const payload = JSON.parse(body.payload) as { blocks: { id: number }[] };
        outputs.set(1, {
          area_id: 3,
          topic_id: 7,
          blocks: payload.blocks.map((block) => ({ blockId: block.id, concepts: [] })),
        });
        return json({ id: 1 });
      }
      if (method === "GET" && /\/jobs\/\d+$/.test(request)) {
        if (control.jobsFail) return json({ status: "failed", topic: null, known: null });
        return json({ status: "done", topic: null, known: null, output: outputs.get(1) });
      }
      if (request.includes("/scan/classification"))
        return json({ area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] });
      if (request === `${BASE_URL}/concepts/marks`) return json([REVIEW_MARKS[0]]);
      if (request.startsWith(`${BASE_URL}/v1/review/concepts`))
        return json([{ concept_id: 1, label: "Alpha", state: "new", added_at: "", last_viewed_at: null, relevance: 0 }]);
      return json({ detail: "not in fake" }, 404);
    });
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
      [SITES_KEY]: ["https://ex.test"],
    });
    const backend = createBackend(api, area, core as unknown as typeof fetch);
    /** The bodies of the jobs queued so far. */
    const jobs = () =>
      core.mock.calls
        .filter(([input, init]) => init?.method === "POST" && String(input) === `${BASE_URL}/jobs`)
        .map(([, init]) => String(init?.body));
    return { page, backend, core, jobs, control };
  }

  it("scanConcepts ends a refusal with its code and sends no core request", async () => {
    const { backend, core } = fixture({ url: PAGE_URL, blocks: [], refusal: "pdf" });
    expect(await backend.scanConcepts()).toEqual({ error: "page cannot be scanned: pdf", code: "pdf" });
    expect(core).not.toHaveBeenCalled();
  });

  it("autoScanPage sends no core request on a refusal", async () => {
    const { backend, core } = fixture({ url: PAGE_URL, blocks: [], refusal: "error_page" });
    expect(await backend.autoScanPage(TAB, PAGE_URL)).toMatchObject({ code: "error_page" });
    expect(core).not.toHaveBeenCalled();
  });

  it("autoScanPage leaves the secret block out of its jobs and counts it", async () => {
    const { backend, jobs } = fixture({ url: PAGE_URL, blocks: [CLEAN, SECRET] });
    try {
      expect(await backend.autoScanPage(TAB, PAGE_URL)).toMatchObject({ secretBlocks: 1 });
      expect(jobs().join()).toContain(CLEAN.text);
      expect(jobs().join()).not.toContain(AWS_KEY);
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("scanConcepts keeps a secret block out of every job and counts it on the result", async () => {
    const { backend, jobs } = fixture({ url: PAGE_URL, blocks: [SECRET, CLEAN] });
    try {
      expect(await backend.scanConcepts()).toMatchObject({ secretBlocks: 1 });
      expect(jobs().join()).toContain(CLEAN.text);
      expect(jobs().join()).not.toContain(AWS_KEY);
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("the legacy scan leaves a secret block out of its jobs", async () => {
    const { backend, jobs } = fixture({ url: PAGE_URL, blocks: [SECRET, CLEAN] });
    await backend.scan().catch(() => undefined);
    expect(jobs().join()).toContain(CLEAN.text);
    expect(jobs().join()).not.toContain(AWS_KEY);
  });

  it("the legacy scan refuses a pdf before the first core request", async () => {
    const { backend, core } = fixture({ url: PAGE_URL, blocks: [], refusal: "pdf" });
    await expect(backend.scan()).rejects.toThrow("page cannot be scanned: pdf");
    expect(core).not.toHaveBeenCalled();
  });

  it("scanConcepts, retry and review work from the page's address when the tab address is hidden", async () => {
    const { backend, jobs } = fixture({ url: PAGE_URL, blocks: [CLEAN] }, undefined);
    try {
      expect(await backend.scanConcepts()).toMatchObject({ secretBlocks: 0 });
      expect(await backend.retryScanChunk(0)).toMatchObject({ chunkId: 0, state: "failed" });
      expect(jobs().join()).toContain(CLEAN.text);
      expect(await backend.review()).toHaveLength(1);
      expect(await backend.storedScan(PAGE_URL)).toBe(true);
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("retry reads the filtered block list: chunk 0 is the first block without a secret", async () => {
    const { backend, jobs, control } = fixture({ url: PAGE_URL, blocks: [SECRET, CLEAN] });
    try {
      await backend.scanConcepts();
      const before = jobs().length;
      control.jobsFail = false;
      expect(await backend.retryScanChunk(0)).toMatchObject({ chunkId: 0, state: "done" });
      expect(jobs().slice(before).join()).toContain(CLEAN.text);
      expect(jobs().join()).not.toContain(AWS_KEY);
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("a chunk retry after a panel scan reads a short page explicitly, so it is not refused near_empty", async () => {
    const { backend } = fixture((explicit) =>
      explicit ? { url: PAGE_URL, blocks: [CLEAN] } : { url: PAGE_URL, blocks: [], refusal: "near_empty" },
    );
    try {
      expect("error" in (await backend.scanConcepts())).toBe(false);
      expect(await backend.retryScanChunk(0)).toMatchObject({ chunkId: 0 });
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("retry reports the refusal of a page that can no longer be scanned", async () => {
    const { page, backend, jobs } = fixture({ url: PAGE_URL, blocks: [CLEAN] });
    try {
      await backend.scanConcepts();
      const before = jobs().length;
      page.reply = { url: PAGE_URL, blocks: [], refusal: "near_empty" };
      expect(await backend.retryScanChunk(0)).toEqual({
        error: "page cannot be scanned: near_empty",
        code: "near_empty",
      });
      expect(jobs()).toHaveLength(before);
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("retry compares the address the page reports, not the hidden tab address", async () => {
    const { page, backend } = fixture({ url: PAGE_URL, blocks: [CLEAN] }, undefined);
    try {
      await backend.scanConcepts();
      page.reply = { url: `${PAGE_URL}/next`, blocks: [CLEAN] };
      expect(await backend.retryScanChunk(0)).toEqual({ error: "page changed since the scan" });
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  describe("rescan", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const rescan = async (backend: ReturnType<typeof createBackend>) => {
      backend.pageMutated(TAB);
      await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    };

    it("leaves a secret block out of its jobs", async () => {
      const { page, backend, jobs } = fixture({ url: PAGE_URL, blocks: [CLEAN] }, undefined);
      try {
        await backend.scanConcepts();
        const before = jobs().length;
        page.reply = { url: PAGE_URL, blocks: [SECRET, { id: "c2", text: "A new sentence about routing." }] };
        await rescan(backend);
        expect(jobs().slice(before).join()).toContain("A new sentence about routing.");
        expect(jobs().join()).not.toContain(AWS_KEY);
      } finally {
        backend.tabNavigated(TAB);
      }
    });

    it("queues nothing for a page that reports another address", async () => {
      const { page, backend, jobs } = fixture({ url: PAGE_URL, blocks: [CLEAN] }, undefined);
      try {
        await backend.scanConcepts();
        const before = jobs().length;
        page.reply = { url: `${PAGE_URL}/next`, blocks: [{ id: "c2", text: "Another page." }] };
        await rescan(backend);
        expect(jobs()).toHaveLength(before);
      } finally {
        backend.tabNavigated(TAB);
      }
    });

    it("queues nothing on a refusal and keeps the review rows of the last good scan", async () => {
      const { page, backend, core, jobs } = fixture({ url: PAGE_URL, blocks: [CLEAN] });
      // The extract succeeds with one concept, so review has a row that belongs to the watched page.
      const answer = core.getMockImplementation()!;
      core.mockImplementation(async (input, init) =>
        /\/jobs\/\d+$/.test(String(input))
          ? json({
              status: "done",
              topic: null,
              known: null,
              output: {
                area_id: 3,
                topic_id: 7,
                blocks: [{ blockId: 0, concepts: [{ conceptId: 1, name: "Alpha", word: "transport" }] }],
              },
            })
          : answer(input, init),
      );
      try {
        await backend.scanConcepts();
        const before = jobs().length;
        page.reply = { url: PAGE_URL, blocks: [], refusal: "error_page" };
        await rescan(backend);
        expect(jobs()).toHaveLength(before);
        expect(await backend.review()).toEqual([expect.objectContaining({ onPage: true })]);
      } finally {
        backend.tabNavigated(TAB);
      }
    });

    it("shows the scan's highlights under the changed block of a rescan", async () => {
      const page = { blocks: [...PAGE_BLOCKS] };
      const highlights: string[][] = [];
      const api = {
        tabs: {
          query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
          sendMessage(_tabId: number, message: { type: string; results?: { blockId: string }[] }) {
            if (message.type === "scan") return Promise.resolve({ url: PAGE_URL, blocks: page.blocks });
            if (message.type === "highlight") highlights.push((message.results ?? []).map((item) => item.blockId));
            return Promise.resolve(undefined);
          },
        },
        runtime: { sendMessage: () => Promise.resolve(undefined) },
      } as unknown as ChromeLike;
      const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
      // The job never resolves its hold: every job answers at once.
      const core = coreFetch(new Promise<void>(() => undefined), 0);
      const backend = createBackend(api, area, core as unknown as typeof fetch);
      try {
        await backend.scanConcepts();
        page.blocks = [
          { id: "b1", text: "The TCP handshake has three steps." },
          { id: "b3", text: "A new sentence about routing." },
        ];
        backend.pageMutated(TAB);
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
        // The rescan reporter starts from the scan's marks: b1 stays shown, and the changed block b3 is added.
        expect(highlights.at(-1)).toEqual(expect.arrayContaining(["b1", "b3"]));
      } finally {
        backend.tabNavigated(TAB);
      }
    });
  });
});

describe("sign-out during a scan", () => {
  const OLD_USAGE = [{ model: "old-model", calls: 1, input_tokens: 10, output_tokens: 5 }];

  /** A backend signed in with a scan one slow extract job long; the tab's page has one block. */
  function signedInScanBackend(area: StorageArea, core: ReturnType<typeof slowExtractFetch>) {
    const api = {
      tabs: {
        query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
        sendMessage: (_tabId: number, message: { type: string }) =>
          Promise.resolve(message.type === "scan" ? { url: PAGE_URL, blocks: PAGE_BLOCKS.slice(0, 1) } : undefined),
      },
      runtime: { sendMessage: () => Promise.resolve(undefined) },
      scripting: scriptingMock(),
    } as unknown as ChromeLike;
    return createBackend(api, area, core.fetchImpl as unknown as typeof fetch);
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("a scan running at sign-out writes no last scan use after it ends", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const backend = signedInScanBackend(area, slowExtractFetch(45_000, OLD_USAGE));
    try {
      const scan = backend.scanConcepts();
      await vi.advanceTimersByTimeAsync(10_000);
      await backend.disconnect();
      await vi.advanceTimersByTimeAsync(50_000);
      await scan;
      expect(await area.get(LAST_SCAN_USE_STORAGE_KEY)).toEqual({});
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("a scan running at sign-out leaves no scan state for a restore under the new account", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const backend = signedInScanBackend(area, slowExtractFetch(45_000));
    try {
      const scan = backend.scanConcepts();
      await vi.advanceTimersByTimeAsync(10_000);
      await backend.disconnect();
      await vi.advanceTimersByTimeAsync(50_000);
      await scan;
      expect(await area.get("scanState")).toEqual({});
      expect(await createScanStateStore(area).read(pageKeyOf(PAGE_URL))).toBeNull();
    } finally {
      backend.tabNavigated(TAB);
    }
  });

  it("disconnect aborts the auto scan running in the registered cancels", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const backend = signedInScanBackend(area, slowExtractFetch(45_000));
    try {
      await backend.addCurrentSite(new URL(PAGE_URL).origin);
      let settled = false;
      const scan = backend.autoScanPage(TAB, PAGE_URL).finally(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(runningScanCancels.size).toBe(1);
      await backend.disconnect();
      // The extract job would finish at 45 s; the abort must settle the scan well before that.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(settled).toBe(true);
      await scan;
      expect(runningScanCancels.size).toBe(0);
    } finally {
      backend.tabNavigated(TAB);
    }
  });
});

describe("sign-out of the scanned pages", () => {
  it("disconnect empties the stored scanned pages", async () => {
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
      scannedPages: [{ pageKey: PAGE_URL, rejected: ["b1"], unseen: [], empty: [] }],
    });
    const scripting = {
      unregisterContentScripts: vi.fn(async () => undefined),
      registerContentScripts: vi.fn(async () => undefined),
      getRegisteredContentScripts: vi.fn(async () => []),
    };
    const api = { tabs: { query: () => Promise.resolve([]) }, scripting } as unknown as ChromeLike;
    const backend = createBackend(api, area, vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch);
    await backend.disconnect();
    expect(await area.get("scannedPages")).toEqual({});
  });

  it("disconnect removes the stored last scan use", async () => {
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
      [LAST_SCAN_USE_STORAGE_KEY]: { pageKey: PAGE_URL, kind: "scan", rows: [] },
    });
    const api = { tabs: { query: () => Promise.resolve([]) }, scripting: scriptingMock() } as unknown as ChromeLike;
    const backend = createBackend(api, area, vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch);
    await backend.disconnect();
    expect(await area.get(LAST_SCAN_USE_STORAGE_KEY)).toEqual({});
  });

  it("a server change removes the stored last scan use", async () => {
    const NEW_BASE_URL = "https://other.test";
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL },
      [LAST_SCAN_USE_STORAGE_KEY]: { pageKey: PAGE_URL, kind: "scan", rows: [] },
    });
    const api = { scripting: scriptingMock() } as unknown as ChromeLike;
    const tokens = new TokenStore(area);
    const backend = createSignInBackend({
      api,
      tokens,
      // The browser sign-in is not part of this test: it only has to return.
      oidc: { signIn: () => Promise.resolve() } as unknown as OidcSession,
      clientAt: () => ({ probe: () => Promise.resolve({}) }) as unknown as CoreClient,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ issuer: "https://issuer.test", client_id: "kata" }), { status: 200 })),
      area,
      examFlag: new ExamModeFlag(area, { addListener() {} }),
      endScanSession: () => undefined,
      scannedPages: createScannedPageStore(area),
      scanState: createScanStateStore(area),
    });
    await backend.signIn({ baseUrl: NEW_BASE_URL });
    expect(await area.get(LAST_SCAN_USE_STORAGE_KEY)).toEqual({});
  });
});

/** The scripting API the session sync and the content script registration call; every call succeeds at once. */
function scriptingMock() {
  return {
    unregisterContentScripts: vi.fn(async () => undefined),
    registerContentScripts: vi.fn(async () => undefined),
    getRegisteredContentScripts: vi.fn(async () => []),
  };
}

describe("shownHighlights known flag", () => {
  const concept = (state: "new" | "learning" | "known") => ({
    word: `w-${state}`,
    conceptId: 1,
    label: "L",
    definition: "",
    state,
    candidates: [],
  });
  const result = {
    areaId: 3,
    topicId: 7,
    area: "Networking",
    topic: "TCP",
    chunks: [],
    badLines: 0,
    blocks: [
      { blockId: "all-known", concepts: [concept("known"), concept("known")] },
      { blockId: "mixed", concepts: [concept("known"), concept("learning")] },
      { blockId: "none", concepts: [] },
    ],
  };

  it("marks a block known only when it has concepts and all are known", () => {
    const known = [...shownHighlights(result).values()].map((item) => [item.blockId, item.known]);
    expect(known).toEqual([
      ["all-known", true],
      ["mixed", false],
      ["none", false],
    ]);
  });
});
