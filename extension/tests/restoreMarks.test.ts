import { describe, expect, it, vi } from "vitest";
import {
  createBackend,
  currentScanIds,
  type Backend,
} from "../src/backgroundBackend";
import { wireBackground } from "../src/background";
import { registerContentScript, type RuntimeLike } from "../src/content";
import { failClosedFlag, gateBackend } from "../src/examModeGate";
import type { ChromeLike } from "../src/messages";
import { pageKeyOf } from "../src/backgroundRescan";
import { createScannedPageStore } from "../src/scannedPages";
import type { StorageArea } from "../src/tokenStore";

const BASE_URL = "https://core.test";
const PAGE_URL = "https://ex.test/lesson";
const SESSION_KEY = "kata.session";
const TAB = 7;
/** The page's blocks now: `h1` keeps its hash, `h2` was edited and has a new one. */
const PAGE_BLOCKS = [
  { id: "h1", text: "The TCP handshake has three steps." },
  { id: "h2", text: "A new paragraph after the edit." },
];
/** The stored marks: block `h1` (still on the page) and block `gone` (its text changed before the reload). */
const STORED_MARKS = {
  area: "Networks",
  area_id: 3,
  topic: "TCP",
  topic_id: 5,
  blocks: [
    {
      block_hash: "h1",
      concepts: [
        {
          word: "handshake",
          concept_id: 11,
          label: "TCP handshake",
          definition: "Three-way connection setup.",
          state: "learning",
          also_known_as: [],
        },
      ],
    },
    {
      block_hash: "gone",
      concepts: [
        {
          word: "socket",
          concept_id: 12,
          label: "Socket",
          definition: "An endpoint.",
          state: "new",
          also_known_as: [],
        },
      ],
    },
  ],
};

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
 * A core for a scan run: its jobs stay `running` until the scan is aborted, or end `failed` at once.
 * The marks route answers STORED_MARKS.
 */
function scanCore(jobs: "running" | "failed") {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "POST" && url === `${BASE_URL}/jobs`) return json({ id: 1 });
    if (method === "GET" && /\/jobs\/\d+$/.test(url)) {
      return jobs === "running"
        ? json({ status: "running", topic: null, known: null })
        : json({
            status: "failed",
            topic: null,
            known: null,
            output: undefined,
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
    if (method === "GET" && url.includes("/scan/marks"))
      return json(STORED_MARKS);
    return json({ detail: "not in fake" }, 404);
  });
}

/** A tab whose content script answers `scan` with PAGE_BLOCKS, and that records every message sent to it. */
function fixture(
  options: {
    signedIn?: boolean;
    coreStatus?: number;
    core?: ReturnType<typeof scanCore>;
  } = {},
) {
  const sent: { tabId: number; message: { type: string } }[] = [];
  const api = {
    tabs: {
      query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
      sendMessage(tabId: number, message: { type: string }) {
        sent.push({ tabId, message });
        if (message.type === "scan")
          return Promise.resolve({
            url: PAGE_URL,
            title: "Lesson",
            blocks: PAGE_BLOCKS,
          });
        return Promise.resolve(undefined);
      },
    },
    runtime: { sendMessage: () => Promise.resolve(undefined) },
  } as unknown as ChromeLike;
  const core =
    options.core ??
    vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      json(STORED_MARKS, options.coreStatus ?? 200),
    );
  const initial: Record<string, unknown> =
    options.signedIn === false
      ? {}
      : { [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } };
  const area = memoryArea(initial);
  const backend = createBackend(api, area, core as unknown as typeof fetch);
  const pages = createScannedPageStore(area);
  return { sent, core, backend, pages };
}

/** The highlight messages sent to the tab, with their results. */
function highlightsOf(sent: { message: { type: string } }[]) {
  return sent
    .map((entry) => entry.message)
    .filter(
      (
        message,
      ): message is { type: "highlight"; results: { blockId: string }[] } =>
        message.type === "highlight",
    );
}

/** The background wiring over a fake chrome: the page:ready listener, and a backend that records its pageReady calls. */
function wiredBackground() {
  const listeners: ((
    message: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
  ) => unknown)[] = [];
  const api = {
    action: { onClicked: { addListener: () => undefined } },
    tabs: { onUpdated: { addListener: () => undefined } },
    runtime: {
      onMessage: {
        addListener: (listener: (typeof listeners)[number]) => {
          listeners.push(listener);
        },
      },
    },
  } as unknown as ChromeLike;
  const pageReady = vi.fn((_tabId: number, _url: string) => Promise.resolve());
  wireBackground(api, { pageReady } as unknown as Backend);
  const send = (message: unknown, sender: unknown) =>
    listeners[0](message, sender, () => undefined);
  return { pageReady, send };
}

describe("page:ready of the content script", () => {
  it("sends one page:ready with the page address from the top frame", () => {
    const sendMessage = vi.fn((_message: unknown) =>
      Promise.resolve(undefined),
    );
    const runtime = {
      onMessage: { addListener: () => undefined },
      sendMessage,
    } as unknown as RuntimeLike;
    registerContentScript(runtime, document);
    expect(sendMessage).toHaveBeenCalledWith({
      type: "page:ready",
      url: document.URL,
    });
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => (message as { type: string }).type === "page:ready",
      ),
    ).toHaveLength(1);
  });

  it("sends no page:ready from a sub-frame", () => {
    const sendMessage = vi.fn((_message: unknown) =>
      Promise.resolve(undefined),
    );
    const runtime = {
      onMessage: { addListener: () => undefined },
      sendMessage,
    } as unknown as RuntimeLike;
    // A sub-frame: its window's top is another window. The proxy stands in for the frame's document.
    const frame = new Proxy(document, {
      get(target, prop) {
        if (prop === "defaultView") return { top: {} };
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === "function"
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    registerContentScript(runtime, frame);
    expect(
      sendMessage.mock.calls.filter(
        ([message]) => (message as { type: string }).type === "page:ready",
      ),
    ).toHaveLength(0);
  });
});

describe("page:ready accepted by the background", () => {
  it("passes a page:ready from a tab with a web address to the backend", () => {
    const { pageReady, send } = wiredBackground();
    send({ type: "page:ready", url: PAGE_URL }, { tab: { id: TAB } });
    expect(pageReady).toHaveBeenCalledWith(TAB, PAGE_URL);
  });

  it("ignores a page:ready from a sender without a tab", () => {
    const { pageReady, send } = wiredBackground();
    send({ type: "page:ready", url: PAGE_URL }, {});
    expect(pageReady).not.toHaveBeenCalled();
  });

  it("ignores a page:ready whose address is not a web address", () => {
    const { pageReady, send } = wiredBackground();
    send({ type: "page:ready", url: "chrome://x" }, { tab: { id: TAB } });
    expect(pageReady).not.toHaveBeenCalled();
  });
});

describe("restore of the marks of a scanned page", () => {
  it("sends the stored marks of the blocks still on the page, with no job queued", async () => {
    const { sent, core, backend, pages } = fixture();
    await pages.write(pageKeyOf(PAGE_URL), {
      rejected: [],
      unseen: [],
      empty: [],
    });
    await backend.pageReady(TAB, PAGE_URL);
    const messages = highlightsOf(sent);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.results).toEqual([
      {
        blockId: "h1",
        topic: { id: 5, category: "Networks", label: "TCP" },
        known: false,
        concepts: [
          {
            word: "handshake",
            conceptId: 11,
            label: "TCP handshake",
            definition: "Three-way connection setup.",
            state: "learning",
            candidates: [],
            alsoKnownAs: [],
          },
        ],
      },
    ]);
    const paths = core.mock.calls.map(([input]) => String(input));
    expect(paths.every((path) => path.includes("/scan/marks"))).toBe(true);
  });

  it("marks a restored block known only when every one of its concepts is known", async () => {
    const allKnown = {
      ...STORED_MARKS,
      blocks: [
        {
          block_hash: "h1",
          concepts: [
            { word: "handshake", concept_id: 11, label: "TCP handshake", definition: "d", state: "known", also_known_as: [] },
            { word: "socket", concept_id: 12, label: "Socket", definition: "d", state: "known", also_known_as: [] },
          ],
        },
      ],
    };
    const { sent, backend, pages } = fixture({
      core: vi.fn(async () => json(allKnown)),
    });
    await pages.write(pageKeyOf(PAGE_URL), { rejected: [], unseen: [], empty: [] });
    await backend.pageReady(TAB, PAGE_URL);
    const messages = highlightsOf(sent);
    expect(messages[0]?.results).toEqual([expect.objectContaining({ blockId: "h1", known: true })]);
  });

  it("makes no core request for a page that is not in the scanned-page store", async () => {
    const { sent, core, backend } = fixture();
    await backend.pageReady(TAB, PAGE_URL);
    expect(core).not.toHaveBeenCalled();
    expect(highlightsOf(sent)).toEqual([]);
  });

  it("sends nothing when signed out", async () => {
    const { sent, core, backend, pages } = fixture({ signedIn: false });
    await pages.write(pageKeyOf(PAGE_URL), {
      rejected: [],
      unseen: [],
      empty: [],
    });
    await backend.pageReady(TAB, PAGE_URL);
    expect(core).not.toHaveBeenCalled();
    expect(highlightsOf(sent)).toEqual([]);
  });

  it("sends nothing when the core has no marks for the page (404)", async () => {
    const { sent, backend, pages } = fixture({ coreStatus: 404 });
    await pages.write(pageKeyOf(PAGE_URL), {
      rejected: [],
      unseen: [],
      empty: [],
    });
    await backend.pageReady(TAB, PAGE_URL);
    expect(highlightsOf(sent)).toEqual([]);
  });

  it("sends nothing in exam mode, and makes no core request", async () => {
    const { sent, core, backend, pages } = fixture();
    await pages.write(pageKeyOf(PAGE_URL), {
      rejected: [],
      unseen: [],
      empty: [],
    });
    await gateBackend(backend, { isOn: () => true }).pageReady(TAB, PAGE_URL);
    expect(core).not.toHaveBeenCalled();
    expect(highlightsOf(sent)).toEqual([]);
  });

  it("a scan that started meanwhile wins: the restore sends no highlight over it", async () => {
    const { sent, core, backend, pages } = fixture({
      core: scanCore("running"),
    });
    await pages.write(pageKeyOf(PAGE_URL), {
      rejected: [],
      unseen: [],
      empty: [],
    });
    const controller = new AbortController();
    const scan = backend.scanConcepts(controller.signal);
    try {
      await vi.waitFor(() => expect(currentScanIds()).toHaveLength(1));
      const before = highlightsOf(sent).length;
      await backend.pageReady(TAB, PAGE_URL);
      // The restore got past the store and the marks read, so the scan guard is what held it back.
      expect(
        core.mock.calls.some(([input]) =>
          String(input).includes("/scan/marks"),
        ),
      ).toBe(true);
      expect(highlightsOf(sent)).toHaveLength(before);
    } finally {
      controller.abort();
      await scan.catch(() => undefined);
    }
  });

  it("restores the marks of a tab while a scan runs on another tab", async () => {
    const { sent, backend, pages } = fixture({ core: scanCore("running") });
    await pages.write(pageKeyOf(PAGE_URL), { rejected: [], unseen: [], empty: [] });
    const controller = new AbortController();
    const scan = backend.scanConcepts(controller.signal);
    try {
      await vi.waitFor(() => expect(currentScanIds()).toHaveLength(1));
      await backend.pageReady(TAB + 1, PAGE_URL);
      expect(sent.filter((entry) => entry.tabId === TAB + 1 && entry.message.type === "highlight")).toHaveLength(1);
    } finally {
      controller.abort();
      await scan.catch(() => undefined);
    }
  });

  it("a scan that starts and ends during the marks read wins: the restore sends nothing", async () => {
    let answerMarks: () => void = () => undefined;
    const scanning = scanCore("failed");
    const core = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/scan/marks")) await new Promise<void>((resolve) => (answerMarks = resolve));
      return scanning(input, init);
    });
    const { sent, backend, pages } = fixture({ core });
    await pages.write(pageKeyOf(PAGE_URL), { rejected: [], unseen: [], empty: [] });
    const restore = backend.pageReady(TAB, PAGE_URL);
    await vi.waitFor(() =>
      expect(core.mock.calls.some(([input]) => String(input).includes("/scan/marks"))).toBe(true),
    );
    await backend.scanConcepts();
    expect(currentScanIds()).toHaveLength(0);
    const before = highlightsOf(sent).length;
    answerMarks();
    await restore;
    expect(highlightsOf(sent)).toHaveLength(before);
  });

  it("waits for the exam flag to load before it reads it, so a waking worker still restores", async () => {
    const { sent, backend, pages } = fixture();
    await pages.write(pageKeyOf(PAGE_URL), { rejected: [], unseen: [], empty: [] });
    const flag = failClosedFlag({ isOn: () => false, load: () => Promise.resolve() });
    const restore = gateBackend(backend, flag).pageReady(TAB, PAGE_URL);
    await flag.load();
    await restore;
    expect(highlightsOf(sent)).toHaveLength(1);
  });

  it("page:ready with another address ends the rescan of that tab, as tabNavigated does", async () => {
    const { backend } = fixture({ core: scanCore("failed") });
    await backend.scanConcepts();
    await backend.pageReady(TAB, "https://ex.test/other");
    expect(await backend.retryScanChunk(0)).toEqual({
      error: "no scan to retry",
    });
  });
});
