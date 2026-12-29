import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBackend, wireBackground, type ChromeLike, type PanelReply } from "../src/background";
import {
  handleContentMessage,
  mountFloatingUi,
  pinScanState,
  registerContentScript,
  showWaitingParts,
  type ContentMessage,
  type RuntimeLike,
} from "../src/content";
import type { ScriptingLike } from "../src/bridgeRegister";
import { scanBlocks } from "../src/scanner";
import type { HighlightResult } from "../src/highlight";
import type { ScanConceptItem } from "../src/coreClientTypes";
import type { StorageArea } from "../src/tokenStore";
import { PinPositionStore } from "../src/ui/card/pinPosition";
import { mountPin } from "../src/ui/card/pin";
import type { ScanProgressMessage } from "../src/messages";
import { SETTINGS_KEYS } from "../src/settingsStore";
import { readText } from "./helpers/nodeFs";
import { coreReply, fakeCoreFetch, type CoreCall, type CoreFetch, type CoreHandlers } from "./helpers/coreMocks";
import type * as PinModule from "../src/ui/card/pin";
import { queryDeep } from "./helpers/shadow";
import { SCREENS } from "../src/ui/panel/screens";
import { failureMessage } from "../src/ui/failureMessages";

// mountPin passes through to the real one; the scan-status test swaps it once to run a scan mid-mount.
vi.mock("../src/ui/card/pin", async (importOriginal) => {
  const actual = await importOriginal<typeof PinModule>();
  return { ...actual, mountPin: vi.fn(actual.mountPin) };
});

/** The request the fake core saw at `index`. */
const sentTo = (fetchImpl: CoreFetch, index = 0): CoreCall => fetchImpl.calls[index];

/** The approved screen inventory: every id here must have a registry entry. */
const INVENTORY: { id: string; surface: string }[] = JSON.parse(readText("tests/fixtures/screen-inventory.json"));

const LONG = "This paragraph is long enough to count as a readable block of page text.";
const TOPIC = { id: 1, category: "ts", label: "Generics" };

function concept(word: string, conceptId: number | null): ScanConceptItem {
  return { word, conceptId, label: word, definition: "", state: "new", candidates: [] };
}

/** In-memory storage area with the StorageArea shape. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea {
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

/** Fake `chrome` object: captures the listeners so tests can fire them. */
function fakeChrome(overrides: Partial<ChromeLike["tabs"]> = {}) {
  let clickListener: ((tab: { windowId?: number }) => void) | undefined;
  let updatedListener: ((tabId: number, changes: { url?: string; status?: string }, tab: { url?: string }) => void) | undefined;
  let messageListener:
    | ((message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void)
    | undefined;
  const open = vi.fn(async () => undefined);
  /** Bridge registration calls in order: "register:<id>:<matches>" and "unregister:<id>". */
  const calls: string[] = [];
  const scripting: ScriptingLike = {
    async registerContentScripts(scripts) {
      for (const script of scripts) calls.push(`register:${script.id}:${script.matches.join(",")}`);
    },
    async unregisterContentScripts({ ids }) {
      for (const id of ids) calls.push(`unregister:${id}`);
    },
  };
  const api: ChromeLike = {
    identity: signInIdentity(),
    action: {
      onClicked: {
        addListener(listener) {
          clickListener = listener;
        },
      },
    },
    sidePanel: { open },
    tabs: {
      query: vi.fn(async () => [{ id: 7 }]),
      sendMessage: vi.fn(async () => ({ blocks: [] })),
      create: vi.fn(async () => ({})),
      onUpdated: {
        addListener(listener) {
          updatedListener = listener;
        },
      },
      ...overrides,
    },
    runtime: {
      onMessage: {
        addListener(listener) {
          messageListener = listener;
        },
      },
      sendMessage: vi.fn(async () => undefined),
    },
    scripting,
  };
  return {
    api,
    open,
    calls,
    click: (tab: { windowId?: number }) => clickListener?.(tab),
    /** Fires a tab update, as the browser does on navigation; `tab` is the tab as it is now. */
    updated: (tabId: number, changes: { url?: string; status?: string }, tab: { url?: string } = {}) =>
      updatedListener?.(tabId, changes, tab),
    /** Sends the content script's page-changed report from tab `tabId`. */
    mutate: (tabId: number) => messageListener?.({ type: "page:mutated" }, { tab: { id: tabId } }, () => undefined),
    /** Sends a runtime message and resolves with what `sendResponse` got. */
    send: (message: unknown, sender: unknown = {}) =>
      new Promise<unknown>((resolve) => {
        const handled = messageListener?.(message, sender, resolve);
        if (handled !== true) resolve(undefined);
      }),
  };
}

describe("content script", () => {
  it("answers scan with the page blocks, id, text and heading only (no DOM element)", () => {
    document.body.innerHTML = `<h2>Alpha</h2><p>${LONG}</p>`;
    const response = handleContentMessage({ type: "scan" }, document);
    expect(response?.blocks).toHaveLength(1);
    expect(Object.keys(response?.blocks[0] ?? {}).sort()).toEqual(["heading", "id", "text"]);
    expect(response?.blocks[0].heading).toBe("Alpha");
    expect(response?.blocks[0].text).toContain("readable block");
  });

  it("answers highlight and clear without a reply", () => {
    document.body.innerHTML = `<p>${LONG}</p>`;
    expect(handleContentMessage({ type: "highlight", results: [] }, document)).toBeUndefined();
    expect(handleContentMessage({ type: "clear" }, document)).toBeUndefined();
  });

  it("registers a runtime listener that replies to scan", () => {
    document.body.innerHTML = `<p>${LONG}</p>`;
    let listener: ((m: unknown, s: unknown, r: (x: unknown) => void) => boolean | void) | undefined;
    const runtime: RuntimeLike = {
      onMessage: {
        addListener(l) {
          listener = l;
        },
      },
      sendMessage: async () => undefined,
    };
    registerContentScript(runtime, document);
    let reply: unknown;
    listener?.({ type: "scan" }, {}, (r) => {
      reply = r;
    });
    expect(reply).toMatchObject({ blocks: [{ text: expect.stringContaining("readable") }] });
  });

  it("reports each DOM change to the background while watched, and stops on unwatch", async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `<p>${LONG}</p>`;
      let listener: ((m: unknown, s: unknown, r: (x: unknown) => void) => boolean | void) | undefined;
      const sent: unknown[] = [];
      const runtime: RuntimeLike = {
        onMessage: {
          addListener(l) {
            listener = l;
          },
        },
        sendMessage: async (message) => {
          // page:ready is the content script's start report, not a page change: these tests check the other messages.
          if ((message as { type: string }).type !== "page:ready") sent.push(message);
          return undefined;
        },
      };
      registerContentScript(runtime, document);
      listener?.({ type: "watch" }, {}, () => undefined);
      document.body.appendChild(document.createElement("p"));
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([{ type: "page:mutated" }]);
      listener?.({ type: "unwatch" }, {}, () => undefined);
      document.body.appendChild(document.createElement("p"));
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("kata's own highlight writes, applied twice, send no page:mutated; a page edit still does", async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `<p>${LONG}</p>`;
      const [block] = scanBlocks(document);
      if (block === undefined) throw new Error("no block scanned");
      let listener: ((m: unknown, s: unknown, r: (x: unknown) => void) => boolean | void) | undefined;
      const sent: unknown[] = [];
      const runtime: RuntimeLike = {
        onMessage: {
          addListener(l) {
            listener = l;
          },
        },
        sendMessage: async (message) => {
          // page:ready is the content script's start report, not a page change: these tests check the other messages.
          if ((message as { type: string }).type !== "page:ready") sent.push(message);
          return undefined;
        },
      };
      registerContentScript(runtime, document);
      listener?.({ type: "watch" }, {}, () => undefined);
      const results: HighlightResult[] = [
        { blockId: block.id, topic: TOPIC, known: false, concepts: [concept("readable", 7)] },
      ];
      listener?.({ type: "highlight", results }, {}, () => undefined);
      expect(document.querySelectorAll("span.hl")).toHaveLength(1);
      // The second apply unwraps the spans first: that normalizes the text nodes, a record with no span.
      listener?.({ type: "highlight", results }, {}, () => undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([]);
      document.body.appendChild(document.createElement("p"));
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([{ type: "page:mutated" }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a page script that swaps a highlight span for text is a page change", async () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = `<p>${LONG}</p>`;
      const [block] = scanBlocks(document);
      if (block === undefined) throw new Error("no block scanned");
      let listener: ((m: unknown, s: unknown, r: (x: unknown) => void) => boolean | void) | undefined;
      const sent: unknown[] = [];
      const runtime: RuntimeLike = {
        onMessage: {
          addListener(l) {
            listener = l;
          },
        },
        sendMessage: async (message) => {
          // page:ready is the content script's start report, not a page change: these tests check the other messages.
          if ((message as { type: string }).type !== "page:ready") sent.push(message);
          return undefined;
        },
      };
      registerContentScript(runtime, document);
      listener?.({ type: "watch" }, {}, () => undefined);
      listener?.(
        { type: "highlight", results: [{ blockId: block.id, topic: TOPIC, known: true, concepts: [concept("readable", 7)] }] },
        {},
        () => undefined,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([]);
      document.querySelector("span.hl")?.replaceWith(document.createTextNode("readable"));
      await vi.advanceTimersByTimeAsync(0);
      expect(sent).toEqual([{ type: "page:mutated" }]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("background wiring", () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens the side panel on action click and flushes the queue", async () => {
    const area = memoryArea({
      "kata.session": { baseUrl: "http://127.0.0.1:8080" },
      "kata.pending": [3],
    });
    const fetchImpl = fakeCoreFetch({
      "PUT /marks/{topic_id}": () => ({ topic_id: 3, topic: "t", category: "c", status: "known" }),
    });
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    chrome.click({ windowId: 2 });
    expect(chrome.open).toHaveBeenCalledWith({ windowId: 2 });
    await vi.waitFor(() => expect(fetchImpl.calls.length).toBeGreaterThan(0));
    await vi.waitFor(async () => expect(await area.get("kata.markQueue")).toEqual({ "kata.markQueue": [] }));
  });

  it("opens the panel through sidebarAction when the browser has no sidePanel", async () => {
    const area = memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
    const fetchImpl = fakeCoreFetch({});
    const chrome = fakeChrome();
    const sidebarOpen = vi.fn(async () => undefined);
    const api: ChromeLike = { ...chrome.api, sidePanel: undefined, sidebarAction: { open: sidebarOpen } };
    wireBackground(api, createBackend(api, area, fetchImpl));
    chrome.click({ windowId: 2 });
    expect(sidebarOpen).toHaveBeenCalledOnce();
    expect(chrome.open).not.toHaveBeenCalled();
  });

  it("opens the side panel for a card:openPanel message from a page tab", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(), fakeCoreFetch({})));
    expect(await chrome.send({ type: "card:openPanel" }, { tab: { id: 7, windowId: 4 } })).toBeUndefined();
    expect(chrome.open).toHaveBeenCalledWith({ windowId: 4 });
    chrome.open.mockClear();
    await chrome.send({ type: "card:openPanel" }, {});
    expect(chrome.open).not.toHaveBeenCalled();
  });

  it("known click while the core is offline returns queued", async () => {
    const area = memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
    const fetchImpl: typeof fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const reply = (await chrome.send({ type: "panel:known", topicId: 9 })) as PanelReply;
    expect(reply).toEqual({ ok: true, data: "queued" });
    expect(await area.get("kata.markQueue")).toEqual({
      "kata.markQueue": [{ kind: "topic", id: 9, state: "known" }],
    });
  });

  it("scan message asks the active tab for blocks and polls each job", async () => {
    const area = memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
    const fetchImpl = fakeCoreFetch({
      "POST /jobs": () => coreReply("POST /jobs", { id: 1 }),
      "GET /jobs/{job_id}": () => coreReply("GET /jobs/{job_id}", { status: "done", topic: { id: 5, category: "c", label: "l" }, known: false }),
    });
    const chrome = fakeChrome({ sendMessage: vi.fn(async () => ({ url: "https://ex.test/", blocks: [{ id: "b1", text: LONG }] })) });
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const reply = (await chrome.send({ type: "panel:scan" })) as PanelReply;
    expect(chrome.api.tabs.sendMessage).toHaveBeenCalledWith(7, { type: "scan" });
    expect(reply).toEqual({
      ok: true,
      data: [{ blockId: "b1", topic: { id: 5, category: "c", label: "l" }, known: false }],
    });
  });

  it("scan without a session replies with the auth error", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea()));
    const reply = (await chrome.send({ type: "panel:scan" })) as PanelReply;
    expect(reply).toEqual({ ok: false, error: "not signed in" });
  });

  it("scan refuses a page that gives no reply as browser_page", async () => {
    const area = memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
    const chrome = fakeChrome({ sendMessage: vi.fn(async () => undefined) });
    wireBackground(chrome.api, createBackend(chrome.api, area));
    const reply = (await chrome.send({ type: "panel:scan" })) as PanelReply;
    expect(reply).toEqual({ ok: false, error: "page cannot be scanned: browser_page" });
  });

  it("review lists the core's concepts, a mark's state and evidence win, an unmarked concept has state null", async () => {
    const area = memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
    const fetchImpl = fakeCoreFetch({
      "GET /v1/review/concepts": () => [
        { concept_id: 1, label: "A", state: "known", added_at: "", last_viewed_at: null, relevance: 0 },
        { concept_id: 2, label: "B", state: "learning", added_at: "", last_viewed_at: null, relevance: 0 },
      ],
      "GET /concepts/marks": () => [
        { concept_id: 1, label: "A", state: "known", evidence: "marked", created_at: "", updated_at: "" },
      ],
    });
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const reply = (await chrome.send({ type: "panel:review" })) as PanelReply;
    expect(reply).toEqual({
      ok: true,
      data: [
        { conceptId: 1, label: "A", state: "known", evidence: "marked", onPage: false },
        { conceptId: 2, label: "B", state: null, evidence: "", onPage: false },
      ],
    });
  });

  it("review with no concept marks still lists the core's concepts, unmarked", async () => {
    const area = memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
    const fetchImpl = fakeCoreFetch({
      "GET /concepts/marks": () => [],
      "GET /v1/review/concepts": () => [
        { concept_id: 3, label: "C", state: "new", added_at: "", last_viewed_at: null, relevance: 0 },
      ],
    });
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const reply = (await chrome.send({ type: "panel:review" })) as PanelReply;
    expect(reply).toEqual({ ok: true, data: [{ conceptId: 3, label: "C", state: null, evidence: "", onPage: false }] });
  });

  it("setConcept PUTs the new state of one concept mark", async () => {
    const area = memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
    const markReply = { concept_id: 3, label: "x", state: "known", evidence: "", created_at: "", updated_at: "" } as const;
    const fetchImpl = fakeCoreFetch({
      "PUT /concepts/{concept_id}/mark": () => markReply,
    });
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const reply = (await chrome.send({ type: "panel:setConcept", conceptId: 3, state: "known" })) as PanelReply;
    expect(reply).toEqual({ ok: true });
    const [call] = fetchImpl.calls;
    expect(call?.url.pathname.endsWith("/concepts/3/mark")).toBe(true);
    expect(call?.method).toBe("PUT");
    expect(call?.body).toEqual({ state: "known", evidence: "" });
  });

  it("setConcept offline queues the mark, the pending count shows it, and flush sends in order", async () => {
    const area = memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
    let online = false;
    const sent: string[] = [];
    const fetchImpl = fakeCoreFetch({
      "PUT /concepts/{concept_id}/mark": (req) => {
        if (!online) throw new TypeError("fetch failed");
        sent.push(req.url.pathname);
        return { concept_id: 3, label: "x", state: "known", evidence: "", created_at: "", updated_at: "" };
      },
    });
    const chrome = fakeChrome();
    const backend = createBackend(chrome.api, area, fetchImpl);
    wireBackground(chrome.api, backend);
    expect(await chrome.send({ type: "panel:setConcept", conceptId: 3, state: "known" })).toEqual({ ok: true });
    expect(await chrome.send({ type: "panel:setConcept", conceptId: 4, state: "unknown" })).toEqual({ ok: true });
    expect(await chrome.send({ type: "panel:pending" })).toEqual({ ok: true, data: 2 });
    online = true;
    expect(await backend.flush()).toEqual({ sent: 2, dropped: 0, kept: 0 });
    expect(sent.map((url) => url.slice(url.indexOf("/concepts/")))).toEqual(["/concepts/3/mark", "/concepts/4/mark"]);
    expect(await chrome.send({ type: "panel:pending" })).toEqual({ ok: true, data: 0 });
  });

  it("setConcept rethrows an auth error instead of queueing it", async () => {
    const area = memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
    // Raw 401: the auth-rejected reply is the one non-core-shaped answer kept raw.
    const fetchImpl: typeof fetch = vi.fn(async () => new Response(null, { status: 401 }));
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const reply = (await chrome.send({ type: "panel:setConcept", conceptId: 3, state: "known" })) as PanelReply;
    expect(reply.ok).toBe(false);
    expect(await area.get("kata.markQueue")).toEqual({});
  });

  it("pending count is zero without a session", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea()));
    expect(await chrome.send({ type: "panel:pending" })).toEqual({ ok: true, data: 0 });
  });

  it("review and setConcept without a session reply with the auth error", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea()));
    expect(await chrome.send({ type: "panel:review" })).toEqual({ ok: false, error: "not signed in" });
    expect(await chrome.send({ type: "panel:setConcept", conceptId: 3, state: "known" })).toEqual({
      ok: false,
      error: "not signed in",
    });
  });

  /** Fake core for the course calls: one ready course (4) and one still processing (5). */
  function courseFetch(openUrl: string) {
    const course = (id: number, status: string) => ({
      id,
      title: `Course ${id}`,
      status,
      concept_ids: [],
      error: null,
      publish_state: status === "ready" ? "ready" : "building",
      open_url: status === "ready" ? openUrl : null,
      created_at: "",
      updated_at: "",
      version: 1,
    });
    return fakeCoreFetch({
      "GET /v1/courses": () => ({ items: [course(4, "ready"), course(5, "processing")], limit: 5, total: 2, next_before_id: null }),
      "DELETE /v1/courses/{course_id}": () => undefined,
    });
  }
  const signedInArea = () => memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });

  it("courses lists every course with its build state, as id, title, state, error, created_at and concept_ids, with the limit and total", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), courseFetch("http://127.0.0.1:8080/c/4/")));
    const reply = (await chrome.send({ type: "panel:courses" })) as PanelReply;
    expect(reply).toEqual({
      ok: true,
      data: {
        items: [
          { id: 4, title: "Course 4", version: 1, state: "ready", error: null, created_at: "", concept_ids: [] },
          { id: 5, title: "Course 5", version: 1, state: "running", error: null, created_at: "", concept_ids: [] },
        ],
        limit: 5,
        total: 2,
      },
    });
  });

  it("deleteCourse deletes the course and replies ok on 204", async () => {
    const chrome = fakeChrome();
    const fetchImpl = courseFetch("http://127.0.0.1:8080/c/4/");
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = (await chrome.send({ type: "panel:deleteCourse", courseId: 4 })) as PanelReply;
    expect(reply).toEqual({ ok: true });
    const deleteCall = fetchImpl.calls.find((call) => call.method === "DELETE");
    expect(deleteCall?.url.href).toBe("http://127.0.0.1:8080/v1/courses/4");
  });

  it("deleteCourse replies ok when the course is already gone (404)", async () => {
    const chrome = fakeChrome();
    const gone = fakeCoreFetch({
      "DELETE /v1/courses/{course_id}": () => coreError(404, "not found"),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), gone));
    expect(await chrome.send({ type: "panel:deleteCourse", courseId: 4 })).toEqual({ ok: true });
  });

  it("createCourse posts the title and replies ok on 202", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /v1/courses": () => coreReply("POST /v1/courses", queuedCourse(6, "Rust basics"), { status: 202 }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = (await chrome.send({ type: "panel:createCourse", title: "Rust basics" })) as PanelReply;
    expect(reply).toEqual({ ok: true });
    const [call] = fetchImpl.calls;
    expect(call?.url.href).toBe("http://127.0.0.1:8080/v1/courses");
    expect(call?.method).toBe("POST");
    expect(call?.body).toEqual({ title: "Rust basics" });
  });

  it("createCourse replies with the core status and course_limit code on 409", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /v1/courses": () => coreError(409, { code: "course_limit", message: "course limit of 3 reached" }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = (await chrome.send({ type: "panel:createCourse", title: "X" })) as PanelReply;
    expect(reply).toMatchObject({ ok: false, status: 409, code: "course_limit" });
    expect(reply).toEqual(expect.objectContaining({ error: expect.any(String) }));
  });

  it("createCourse replies with the course_name_taken code on 409", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /v1/courses": () => coreError(409, { code: "course_name_taken", message: "taken" }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = (await chrome.send({ type: "panel:createCourse", title: "X" })) as PanelReply;
    expect(reply).toMatchObject({ ok: false, status: 409, code: "course_name_taken" });
  });

  it("regenerateCourse posts to the core regenerate route and replies ok on 202", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /v1/courses/{course_id}/regenerate": () =>
        coreReply("POST /v1/courses/{course_id}/regenerate", queuedCourse(7, "Rust basics"), { status: 202 }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = (await chrome.send({ type: "panel:regenerateCourse", courseId: 7 })) as PanelReply;
    expect(reply).toEqual({ ok: true });
    const [call] = fetchImpl.calls;
    expect(call?.url.href).toBe("http://127.0.0.1:8080/v1/courses/7/regenerate");
    expect(call?.method).toBe("POST");
  });

  it("regenerateCourse replies with the core status and code on 409", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /v1/courses/{course_id}/regenerate": () => coreError(409, { code: "course_limit", message: "course limit of 3 reached" }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = (await chrome.send({ type: "panel:regenerateCourse", courseId: 7 })) as PanelReply;
    expect(reply).toMatchObject({ ok: false, status: 409, code: "course_limit" });
  });

  it("openCourse opens the course's open_url in a new tab", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), courseFetch("http://127.0.0.1:8080/c/4/")));
    const reply = (await chrome.send({ type: "panel:openCourse", courseId: 4 })) as PanelReply;
    expect(reply).toEqual({ ok: true });
    expect(chrome.api.tabs.create).toHaveBeenCalledWith({ url: "http://127.0.0.1:8080/c/4/" });
  });

  it.each(["draft", "queued", "building", "failed"])(
    "openCourse on a %s course without open_url shows the not-published text and opens no tab",
    async (publishState) => {
      const chrome = fakeChrome();
      const unpublished = { id: 6, title: "C6", status: "ready", concept_ids: [], error: null, publish_state: publishState, open_url: null, created_at: "", updated_at: "", version: 1 };
      const fetchImpl = fakeCoreFetch({
        "GET /v1/courses": () => coreReply("GET /v1/courses", { items: [unpublished], limit: 5, total: 1, next_before_id: null }),
      });
      wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
      const reply = (await chrome.send({ type: "panel:openCourse", courseId: 6 })) as PanelReply;
      expect(reply).toEqual({ ok: false, error: "This course is not published yet." });
      expect(chrome.api.tabs.create).not.toHaveBeenCalled();
    },
  );

  it("openCourse treats a course without the open_url field as not published", async () => {
    const chrome = fakeChrome();
    const older = { id: 6, title: "C6", status: "ready", concept_ids: [], error: null, publish_state: "ready", created_at: "", updated_at: "" };
    // Raw body on purpose: the schema requires open_url, and this test simulates an older core that omits it.
    const fetchImpl = fakeCoreFetch({
      "GET /v1/courses": () => new Response(JSON.stringify({ items: [older], limit: 5, total: 1 }), { status: 200 }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = (await chrome.send({ type: "panel:openCourse", courseId: 6 })) as PanelReply;
    expect(reply).toEqual({ ok: false, error: "This course is not published yet." });
    expect(chrome.api.tabs.create).not.toHaveBeenCalled();
  });

  it("openCourse opens a learn-origin open_url the core sent, not only the saved core origin", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), courseFetch("https://learn.example/courses/7")));
    const reply = (await chrome.send({ type: "panel:openCourse", courseId: 4 })) as PanelReply;
    expect(reply).toEqual({ ok: true });
    expect(chrome.api.tabs.create).toHaveBeenCalledWith({ url: "https://learn.example/courses/7" });
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "not a url"])(
    "openCourse refuses a non-web open_url (%s) and opens no tab",
    async (openUrl) => {
      const chrome = fakeChrome();
      wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), courseFetch(openUrl)));
      const reply = (await chrome.send({ type: "panel:openCourse", courseId: 4 })) as PanelReply;
      expect(reply).toEqual({ ok: false, error: "course link is outside the core" });
      expect(chrome.api.tabs.create).not.toHaveBeenCalled();
    },
  );

  it("openCourse on an id that is not in the course list opens no tab", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), courseFetch("https://learn.invalid/courses/4")));
    const reply = (await chrome.send({ type: "panel:openCourse", courseId: 99 })) as PanelReply;
    expect(reply).toEqual({ ok: false, error: "course is not ready" });
    expect(chrome.api.tabs.create).not.toHaveBeenCalled();
  });

  it("courses and openCourse without a session reply with the auth error", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea()));
    expect(await chrome.send({ type: "panel:courses" })).toEqual({ ok: false, error: "not signed in" });
    expect(await chrome.send({ type: "panel:openCourse", courseId: 4 })).toEqual({
      ok: false,
      error: "not signed in",
    });
    expect(await chrome.send({ type: "panel:deleteCourse", courseId: 4 })).toEqual({
      ok: false,
      error: "not signed in",
    });
  });
});

/** A course the core answers with while it builds: the full course shape, status 202 on create and regenerate. */
function queuedCourse(id: number, title: string) {
  return {
    id,
    title,
    status: "processing",
    concept_ids: [],
    error: null,
    publish_state: "building",
    open_url: null,
    job_id: 1,
    created_at: "",
    updated_at: "",
    version: 1,
  };
}

/**
 * Core error reply (a `detail` body with a non-success status). coreReply builds success replies only,
 * so error replies stay raw Responses.
 */
function coreError(status: number, detail: unknown): Response {
  return new Response(JSON.stringify({ detail }), { status, headers: { "Content-Type": "application/json" } });
}

/** chrome.identity fake for the browser sign-in: the redirect carries the code and the state of the request. */
function signInIdentity(): NonNullable<ChromeLike["identity"]> {
  return {
    getRedirectURL: () => "https://ext.test/cb",
    launchWebAuthFlow: async ({ url }) => `https://ext.test/cb?code=C1&state=${new URL(url).searchParams.get("state")}`,
  };
}

/**
 * Fake Pocket ID and core for sign-in: the health probe, the core's OIDC settings and the token
 * endpoint; each answer can be replaced.
 */
function signInFetch(
  health: () => Response = () => coreReply("GET /v1/health/deep", { status: "ok", checks: { db: true, migrations: true }, cloud_usage: {} }),
  token: () => Response = () =>
    new Response(JSON.stringify({ access_token: "acc-new", refresh_token: "ref-new", expires_in: 3600 }), { status: 200 }),
): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/v1/health/deep")) return health();
    // Pocket ID replies (issuer, token) are not core routes, so they stay raw Responses.
    if (url.endsWith("/v1/oidc/extension-settings")) {
      return new Response(JSON.stringify({ issuer: "https://pocket-id.test", client_id: "kata-ext" }), { status: 200 });
    }
    return token();
  });
}

describe("background tracks, exam results and ignored list wiring", () => {
  const signedInArea = () => memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });
  const track = { id: 3, name: "Rust", deadline: "2026-12-01", priority: 1, status: "active", items: [], created_at: "", updated_at: "" };

  it("tracks lists one page with the limit and the before_id query", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "GET /v1/tracks": () => coreReply("GET /v1/tracks", { items: [track], next_before_id: null }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const result = (await chrome.send({ type: "panel:tracks", limit: 5, beforeId: 12 })) as PanelReply;
    expect(result).toEqual({ ok: true, data: { items: [track], next_before_id: null } });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/v1/tracks?limit=5&before_id=12");
  });

  it("getTrack reads one track by id", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "GET /v1/tracks/{track_id}": () => coreReply("GET /v1/tracks/{track_id}", track),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:getTrack", trackId: 3 })).toEqual({ ok: true, data: track });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/v1/tracks/3");
  });

  it("createTrack posts the track input and replies with the new track", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /v1/tracks": () => coreReply("POST /v1/tracks", track, { status: 201 }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const input = { name: "Rust", deadline: "2026-12-01" };
    expect(await chrome.send({ type: "panel:createTrack", input })).toEqual({ ok: true, data: track });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/v1/tracks");
    expect(sentTo(fetchImpl).method).toBe("POST");
    expect(sentTo(fetchImpl).body).toEqual(input);
  });

  it("patchTrack sends only the patch fields to the track", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "PATCH /v1/tracks/{track_id}": () => coreReply("PATCH /v1/tracks/{track_id}", { ...track, status: "paused" }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = (await chrome.send({ type: "panel:patchTrack", trackId: 3, patch: { status: "paused" } })) as PanelReply;
    expect(reply).toEqual({ ok: true, data: { ...track, status: "paused" } });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/v1/tracks/3");
    expect(sentTo(fetchImpl).method).toBe("PATCH");
    expect(sentTo(fetchImpl).body).toEqual({ status: "paused" });
  });

  it("deleteTrack deletes the track and replies ok on 204", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "DELETE /v1/tracks/{track_id}": () => coreReply("DELETE /v1/tracks/{track_id}", undefined),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:deleteTrack", trackId: 3 })).toEqual({ ok: true });
    expect(sentTo(fetchImpl).method).toBe("DELETE");
  });

  it("addDecisionPoint posts the point after a plan position", async () => {
    const chrome = fakeChrome();
    const point = { id: 8, track_id: 3, after_position: 2, due_on: "2026-12-05", choice: null, created_at: "", decided_at: null, status: "open", target_track_id: null };
    const fetchImpl = fakeCoreFetch({
      "POST /v1/tracks/{track_id}/decision-points": () => coreReply("POST /v1/tracks/{track_id}/decision-points", point, { status: 201 }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const input = { after_position: 2, due_on: "2026-12-05" };
    expect(await chrome.send({ type: "panel:addDecisionPoint", trackId: 3, input })).toEqual({ ok: true, data: point });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/v1/tracks/3/decision-points");
    expect(sentTo(fetchImpl).body).toEqual(input);
  });

  it("addQuizSource queues the URL and replies with the job id", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /quiz/sources": () => coreReply("POST /quiz/sources", { id: 9 }, { status: 202 }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:addQuizSource", url: "https://example.org/q" })).toEqual({ ok: true, data: 9 });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/quiz/sources");
    expect(sentTo(fetchImpl).body).toEqual({ url: "https://example.org/q" });
  });

  it("addQuizSource passes the core's source_pending code on a refusal", async () => {
    const chrome = fakeChrome();
    const message = "source is pending: the owner must trust it before a quiz uses it";
    const fetchImpl = fakeCoreFetch({
      "POST /quiz/sources": () => new Response(JSON.stringify({ detail: { code: "source_pending", message } }), { status: 400 }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:addQuizSource", url: "https://example.org/q" })).toMatchObject({ ok: false, status: 400, code: "source_pending" });
  });

  it("panel:miniQuiz fetches the mini quiz and replies with its questions", async () => {
    const chrome = fakeChrome();
    const questions = [{ id: 4, question: "What is SYN?", choices: ["SYN", "ACK"], licence: "CC0", source_url: "https://example.org/q", tier: 1 }];
    const fetchImpl = fakeCoreFetch({
      "GET /quiz/mini": () => coreReply("GET /quiz/mini", questions),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:miniQuiz" })).toEqual({ ok: true, data: questions });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/quiz/mini");
    expect(sentTo(fetchImpl).method).toBe("GET");
  });

  it("importExamResult posts the raw payload and replies with the stored result", async () => {
    const chrome = fakeChrome();
    const result = { id: 2, origin: "exam", taken_at: "", passed: null, score: null, status: "pending", concepts: [] };
    const fetchImpl = fakeCoreFetch({
      "POST /exams/import": () => coreReply("POST /exams/import", result),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:importExamResult", payload: '{"score":7}' })).toEqual({ ok: true, data: result });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/exams/import");
    expect(sentTo(fetchImpl).raw).toBe('{"score":7}');
  });

  it("confirmExamResult posts the confirmed concept ids", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /exams/{result_id}/confirm": () => coreReply("POST /exams/{result_id}/confirm", { id: 2, origin: "exam", taken_at: "", passed: null, score: null, status: "confirmed", concepts: [] }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    await chrome.send({ type: "panel:confirmExamResult", resultId: 2, conceptIds: [4, 5] });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/exams/2/confirm");
    expect(sentTo(fetchImpl).body).toEqual({ concept_ids: [4, 5] });
  });

  it("dismissExamResult posts to the dismiss route", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /exams/{result_id}/dismiss": () => coreReply("POST /exams/{result_id}/dismiss", { id: 2, origin: "exam", taken_at: "", passed: null, score: null, status: "dismissed", concepts: [] }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    await chrome.send({ type: "panel:dismissExamResult", resultId: 2 });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/exams/2/dismiss");
  });

  it("ignored lists the ignored concepts; ignoreConcept and unignoreConcept use the ignore route", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "GET /concepts/ignored": () => coreReply("GET /concepts/ignored", [{ concept_id: 4, label: "Borrow" }]),
      "PUT /concepts/{concept_id}/ignore": () => coreReply("PUT /concepts/{concept_id}/ignore", undefined),
      "DELETE /concepts/{concept_id}/ignore": () => coreReply("DELETE /concepts/{concept_id}/ignore", undefined),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:ignored" })).toEqual({ ok: true, data: [{ concept_id: 4, label: "Borrow" }] });
    expect(await chrome.send({ type: "panel:ignoreConcept", conceptId: 4 })).toEqual({ ok: true });
    expect(sentTo(fetchImpl, 1).method).toBe("PUT");
    expect(await chrome.send({ type: "panel:unignoreConcept", conceptId: 4 })).toEqual({ ok: true });
    expect(sentTo(fetchImpl, 2).method).toBe("DELETE");
    expect(sentTo(fetchImpl, 2).url.href).toBe("http://127.0.0.1:8080/concepts/4/ignore");
  });

  it("a refused track write replies with the core status and code", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /v1/tracks": () => coreError(409, { code: "track_name_taken", message: "taken" }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = await chrome.send({ type: "panel:createTrack", input: { name: "Rust", deadline: "2026-12-01" } });
    expect(reply).toMatchObject({ ok: false, status: 409, code: "track_name_taken" });
  });

  it("track, exam and ignored messages without a session reply with the auth error", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea()));
    expect(await chrome.send({ type: "panel:tracks" })).toEqual({ ok: false, error: "not signed in" });
    expect(await chrome.send({ type: "panel:ignored" })).toEqual({ ok: false, error: "not signed in" });
    expect(await chrome.send({ type: "panel:dismissExamResult", resultId: 2 })).toEqual({ ok: false, error: "not signed in" });
  });
});

describe("background feed tabs wiring: aliases, summary and jokes", () => {
  const signedInArea = () => memoryArea({ "kata.session": { baseUrl: "http://127.0.0.1:8080" } });

  it("markConceptViewed stamps the concept and replies ok on 204", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /concepts/{concept_id}/viewed": () => coreReply("POST /concepts/{concept_id}/viewed", undefined),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:markConceptViewed", conceptId: 3 })).toEqual({ ok: true });
    expect(sentTo(fetchImpl).method).toBe("POST");
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/concepts/3/viewed");
  });

  it("listConceptAliases gets the aliases of one concept", async () => {
    const chrome = fakeChrome();
    const rows = [{ id: 5, concept_id: 3, alias: "parts", private: false }];
    const fetchImpl = fakeCoreFetch({
      "GET /concepts/{concept_id}/aliases": () => coreReply("GET /concepts/{concept_id}/aliases", rows),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:listConceptAliases", conceptId: 3 })).toEqual({ ok: true, data: rows });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/concepts/3/aliases");
  });

  it("addConceptAlias posts the alias and replies with the new alias", async () => {
    const chrome = fakeChrome();
    const row = { id: 5, concept_id: 3, alias: "parts", private: false };
    const fetchImpl = fakeCoreFetch({
      "POST /concepts/{concept_id}/aliases": () => coreReply("POST /concepts/{concept_id}/aliases", row),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:addConceptAlias", conceptId: 3, alias: "parts" })).toEqual({ ok: true, data: row });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/concepts/3/aliases");
    expect(sentTo(fetchImpl).method).toBe("POST");
    expect(sentTo(fetchImpl).body).toEqual({ alias: "parts" });
  });

  it("addConceptAlias replies with the core 409 status and code when the alias exists", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /concepts/{concept_id}/aliases": () => coreError(409, { code: "alias_exists", message: "taken" }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = await chrome.send({ type: "panel:addConceptAlias", conceptId: 3, alias: "parts" });
    expect(reply).toMatchObject({ ok: false, status: 409, code: "alias_exists" });
  });

  it("requestSummary posts the url and text and replies with the summary or the job id", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /summary": () => coreReply("POST /summary", { status: "done", summary: "short" }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:requestSummary", url: "https://p", text: "page" })).toEqual({
      ok: true,
      data: { status: "done", summary: "short" },
    });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/summary");
    expect(sentTo(fetchImpl).method).toBe("POST");
    expect(sentTo(fetchImpl).body).toEqual({ url: "https://p", text: "page" });
  });

  it("cachedSummary gets the cached summary by url and text hash, null when nothing is cached", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "GET /summary": () => coreReply("GET /summary", { summary: "short" }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:cachedSummary", url: "https://p", textSha256: "abc" })).toEqual({ ok: true, data: "short" });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/summary?url=https%3A%2F%2Fp&text_sha256=abc");
    const missingChrome = fakeChrome();
    const missing = fakeCoreFetch({
      "GET /summary": () => coreError(404, "summary not found"),
    });
    wireBackground(missingChrome.api, createBackend(missingChrome.api, signedInArea(), missing));
    expect(await missingChrome.send({ type: "panel:cachedSummary", url: "https://p", textSha256: "abc" })).toEqual({ ok: true, data: null });
  });

  it("nextJoke replies with the joke, or null when jokes are off", async () => {
    const chrome = fakeChrome();
    const joke = { text: "Why?", source_id: "local", attribution: "local", licence_name: "CC0", licence_url: "https://example.org/cc0" };
    const fetchImpl = fakeCoreFetch({
      "GET /jokes/next": () => coreReply("GET /jokes/next", joke),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:nextJoke" })).toEqual({ ok: true, data: joke });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/jokes/next");
    const offChrome = fakeChrome();
    const off = fakeCoreFetch({
      "GET /jokes/next": () => coreError(404, "jokes disabled"),
    });
    wireBackground(offChrome.api, createBackend(offChrome.api, signedInArea(), off));
    expect(await offChrome.send({ type: "panel:nextJoke" })).toEqual({ ok: true, data: null });
  });

  it("listJokeSources lists the enabled sources in order", async () => {
    const chrome = fakeChrome();
    const sources = [{ id: "dad-jokes", attribution: "Dad jokes", licence_name: "CC0", licence_url: "https://example.org/cc0" }];
    const fetchImpl = fakeCoreFetch({
      "GET /jokes/sources": () => coreReply("GET /jokes/sources", sources),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:listJokeSources" })).toEqual({ ok: true, data: sources });
    expect(sentTo(fetchImpl).url.href).toBe("http://127.0.0.1:8080/jokes/sources");
  });

  it("ignored list round trip: Restore unignores and Undo ignores again, on the ignore route", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "PUT /concepts/{concept_id}/ignore": () => coreReply("PUT /concepts/{concept_id}/ignore", undefined),
      "DELETE /concepts/{concept_id}/ignore": () => coreReply("DELETE /concepts/{concept_id}/ignore", undefined),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    expect(await chrome.send({ type: "panel:unignoreConcept", conceptId: 5 })).toEqual({ ok: true });
    expect(sentTo(fetchImpl, 0).method).toBe("DELETE");
    expect(await chrome.send({ type: "panel:ignoreConcept", conceptId: 5 })).toEqual({ ok: true });
    expect(sentTo(fetchImpl, 1).method).toBe("PUT");
    expect(sentTo(fetchImpl, 1).url.href).toBe("http://127.0.0.1:8080/concepts/5/ignore");
  });

  it("settings local model status queues a modelhost.status job and replies with its output", async () => {
    const chrome = fakeChrome();
    const fetchImpl = fakeCoreFetch({
      "POST /jobs": () => coreReply("POST /jobs", { id: 7 }),
      "GET /jobs/{job_id}": () => coreReply("GET /jobs/{job_id}", { status: "done", known: null, topic: null, output: { ok: true, text: "up" } }),
    });
    wireBackground(chrome.api, createBackend(chrome.api, signedInArea(), fetchImpl));
    const reply = await chrome.send({ type: "panel:modelhost", request: { action: "status" } });
    expect(reply).toEqual({ ok: true, data: { ok: true, text: "up" } });
    expect(sentTo(fetchImpl, 0).url.href).toBe("http://127.0.0.1:8080/jobs");
    expect(sentTo(fetchImpl, 0).body).toEqual({ payload: "{}", kind: "modelhost.status" });
    expect(sentTo(fetchImpl, 1).url.href).toBe("http://127.0.0.1:8080/jobs/7");
  });

  it("feed tab messages without a session reply with the auth error", async () => {
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea()));
    expect(await chrome.send({ type: "panel:nextJoke" })).toEqual({ ok: false, error: "not signed in" });
    expect(await chrome.send({ type: "panel:requestSummary", url: "https://p", text: "page" })).toEqual({ ok: false, error: "not signed in" });
  });
});

describe("sign-in, server change and disconnect", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("probes the typed server, signs in through the browser and saves the normalised origin", async () => {
    const area = memoryArea();
    const fetchImpl = signInFetch();
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const input = { baseUrl: "https://kata.lan:9000/base/" };
    expect(await chrome.send({ type: "panel:signIn", input })).toEqual({ ok: true });
    expect(await area.get("kata.session")).toEqual({
      "kata.session": { baseUrl: "https://kata.lan:9000/base" },
    });
    expect(await area.get("kata.oidc")).toEqual({
      "kata.oidc": {
        accessToken: "acc-new",
        refreshToken: "ref-new",
        expiresAt: expect.any(Number),
        issuer: "https://pocket-id.test",
        clientId: "kata-ext",
      },
    });
    const urls = vi.mocked(fetchImpl).mock.calls.map(([url]) => String(url));
    expect(urls).toEqual([
      "https://kata.lan:9000/base/v1/health/deep",
      "https://kata.lan:9000/base/v1/oidc/extension-settings",
      "https://pocket-id.test/api/oidc/token",
    ]);
    expect(chrome.calls).toEqual(["unregister:kata-bridge", "register:kata-bridge:https://*/c/*"]);
  });

  it("refuses an invalid server URL before any request", async () => {
    const area = memoryArea();
    const fetchImpl = signInFetch();
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const reply = await chrome.send({ type: "panel:signIn", input: { baseUrl: "ftp://kata.lan" } });
    expect(reply).toEqual({ ok: false, error: "server URL must use http or https" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await area.get("kata.session")).toEqual({});
  });

  it("reports an unreachable server and saves nothing", async () => {
    const area = memoryArea();
    const fetchImpl = signInFetch(() => {
      throw new TypeError("fetch failed");
    });
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const input = { baseUrl: "https://kata.lan:9000" };
    expect(await chrome.send({ type: "panel:signIn", input })).toEqual({ ok: false, error: "core is unreachable" });
    expect(vi.mocked(fetchImpl)).toHaveBeenCalledTimes(1);
    expect(await area.get("kata.session")).toEqual({});
  });

  it("reports an address that does not answer as a kata core", async () => {
    const area = memoryArea();
    const fetchImpl = signInFetch(() => new Response("<html>not kata</html>", { status: 200 }));
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const input = { baseUrl: "https://example.org" };
    expect(await chrome.send({ type: "panel:signIn", input })).toEqual({
      ok: false,
      error: "address does not answer as a kata core",
    });
    expect(vi.mocked(fetchImpl)).toHaveBeenCalledTimes(1);
    expect(await area.get("kata.session")).toEqual({});
  });

  it("reports a refused token exchange and saves nothing", async () => {
    const area = memoryArea();
    const fetchImpl = signInFetch(undefined, () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, fetchImpl));
    const input = { baseUrl: "https://kata.lan:9000" };
    expect(await chrome.send({ type: "panel:signIn", input })).toEqual({
      ok: false,
      error: "token endpoint answered 400",
    });
    expect(await area.get("kata.session")).toEqual({});
    expect(await area.get("kata.oidc")).toEqual({});
    expect(chrome.calls).toEqual([]);
  });

  it("changing the server replaces the session and moves the bridge to the new origin", async () => {
    const area = memoryArea();
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, signInFetch()));
    await chrome.send({ type: "panel:signIn", input: { baseUrl: "http://127.0.0.1:8080" } });
    await chrome.send({ type: "panel:signIn", input: { baseUrl: "https://kata.example:9443" } });
    expect(await area.get("kata.session")).toEqual({
      "kata.session": { baseUrl: "https://kata.example:9443" },
    });
    expect(chrome.calls).toEqual([
      "unregister:kata-bridge",
      "register:kata-bridge:http://*/c/*",
      "unregister:kata-bridge",
      "register:kata-bridge:https://*/c/*",
    ]);
  });

  it("changing from another server clears the pending marks and the exam flag", async () => {
    const area = memoryArea({
      "kata.session": { baseUrl: "http://127.0.0.1:8080" },
      "kata.markQueue": [{ kind: "topic", id: 4, state: "known" }],
      "kata.examMode": { sessionId: 1, startedAt: 0, lastActivityAt: 0, idleTimeoutSeconds: 60 },
    });
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, signInFetch()));
    expect(await chrome.send({ type: "panel:signIn", input: { baseUrl: "https://kata.lan:9000" } })).toEqual({ ok: true });
    expect(await area.get("kata.markQueue")).toEqual({});
    expect(await area.get("kata.examMode")).toEqual({});
  });

  it("a failed bridge update after the token exchange drops the tokens and reports the error", async () => {
    const area = memoryArea();
    const chrome = fakeChrome();
    chrome.api.scripting.registerContentScripts = async () => {
      throw new Error("bridge refused");
    };
    wireBackground(chrome.api, createBackend(chrome.api, area, signInFetch()));
    const input = { baseUrl: "https://kata.lan:9000" };
    expect(await chrome.send({ type: "panel:signIn", input })).toEqual({ ok: false, error: "bridge refused" });
    expect(await area.get("kata.oidc")).toEqual({});
    expect(await area.get("kata.session")).toEqual({});
  });

  it("disconnect clears the session, the bridge, the pending marks and the exam flag", async () => {
    const area = memoryArea({
      "kata.session": { baseUrl: "http://127.0.0.1:8080" },
      "kata.pending": [3],
      "kata.markQueue": [{ kind: "topic", id: 4, state: "known" }],
      "kata.examMode": { sessionId: 1, startedAt: 0, lastActivityAt: 0, idleTimeoutSeconds: 60 },
    });
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, area, signInFetch()));
    expect(await chrome.send({ type: "panel:disconnect" })).toEqual({ ok: true });
    expect(await area.get("kata.session")).toEqual({});
    expect(await area.get("kata.pending")).toEqual({});
    expect(await area.get("kata.markQueue")).toEqual({});
    expect(await area.get("kata.examMode")).toEqual({});
    expect(chrome.calls).toEqual(["unregister:kata-bridge"]);
    expect(await chrome.send({ type: "panel:scan" })).toEqual({ ok: false, error: "not signed in" });
  });
});

/** Fake core for the concept scan: a stored classification, then one finished job with `output`. */
function conceptHandlers(output: unknown): CoreHandlers {
  return {
    "POST /jobs": () => coreReply("POST /jobs", { id: 1 }),
    "GET /scan/classification": () =>
      coreReply("GET /scan/classification", { area_id: 2, topic_id: 5, area: "a", topic: "t", candidates: [] }),
    // Raw Response: `output` is the caller's arbitrary job output (typed unknown), so no schema applies.
    "GET /jobs/{job_id}": () => new Response(JSON.stringify({ status: "done", output }), { status: 200 }),
  };
}

function conceptFetch(output: unknown): CoreFetch {
  return fakeCoreFetch(conceptHandlers(output));
}

/** Extraction output: one block with a known, an ignored and an unknown concept. */
const CONCEPT_OUTPUT = {
  blocks: [
    {
      blockId: 0,
      concepts: [
        { word: "alpha", conceptId: 10, state: "known" },
        { word: "beta", conceptId: 11, state: "ignored" },
        { word: "gamma", conceptId: 12, state: "unknown" },
      ],
    },
  ],
};

/** Page scan answers with one block; any other content message gets no answer. */
const pageBlocks = async (_tabId: number, message: ContentMessage) =>
  message.type === "scan" ? { url: "https://ex.test/page?x=1#top", blocks: [{ id: "b1", text: LONG }] } : undefined;

describe("auto-scan on a finished page load", () => {
  const AUTO = {
    "kata.session": { baseUrl: "http://127.0.0.1:8080" },
    [SETTINGS_KEYS.autoScanSites]: ["https://ex.test"],
  };

  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("a finished load of a listed site starts the scan of that tab", async () => {
    const sendMessage = vi.fn(pageBlocks);
    const chrome = fakeChrome({ sendMessage });
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(AUTO), conceptFetch(CONCEPT_OUTPUT)));
    chrome.updated(7, { status: "complete" }, { url: "https://ex.test/lesson" });
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(7, { type: "scan" }));
    // The listener starts async work with no handle; let a second scan start before counting the scans.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const scans = sendMessage.mock.calls.filter(([, message]) => (message as { type?: string }).type === "scan");
    expect(scans).toHaveLength(1);
  });

  it("a finished load of a page whose site is not listed starts no scan", async () => {
    const sendMessage = vi.fn(pageBlocks);
    const chrome = fakeChrome({ sendMessage });
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(AUTO), conceptFetch(CONCEPT_OUTPUT)));
    chrome.updated(7, { status: "complete" }, { url: "https://other.test/lesson" });
    // The listener starts async work with no handle; let it finish before asserting nothing ran.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("a load that is not finished yet starts no scan", async () => {
    const sendMessage = vi.fn(pageBlocks);
    const chrome = fakeChrome({ sendMessage });
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(AUTO), conceptFetch(CONCEPT_OUTPUT)));
    chrome.updated(7, { status: "loading" }, { url: "https://ex.test/lesson" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe("background concept scan and rescan", () => {
  const SESSION = { "kata.session": { baseUrl: "http://127.0.0.1:8080" } };
  const PAGE = [{ id: 7, url: "https://ex.test/page?x=1#top" }];

  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("scanConcepts replies with the page concepts, ignored ones dropped, keyed by the URL without fragment", async () => {
    const fetchImpl = conceptFetch(CONCEPT_OUTPUT);
    const chrome = fakeChrome({ query: vi.fn(async () => PAGE), sendMessage: vi.fn(pageBlocks) });
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(SESSION), fetchImpl));
    const reply = (await chrome.send({ type: "panel:scanConcepts" })) as PanelReply;
    expect(reply).toEqual({
      ok: true,
      data: {
        areaId: 2,
        topicId: 5,
        area: "a",
        topic: "t",
        badLines: 0,
        secretBlocks: 0,
        blocks: [
          {
            blockId: "b1",
            concepts: [
              { word: "alpha", conceptId: 10, state: "known", sources: ["https://ex.test/page?x=1"] },
              { word: "gamma", conceptId: 12, state: "unknown", sources: ["https://ex.test/page?x=1"] },
            ],
          },
        ],
        chunks: [{ chunkId: 0, state: "done" }],
      },
    });
    const keyed = fetchImpl.calls.some((call) =>
      call.url.href.includes(`page_key=${encodeURIComponent("https://ex.test/page?x=1")}`),
    );
    expect(keyed).toBe(true);
  });

  it("review marks concepts on the page only while the active tab shows the scanned page", async () => {
    const fetchImpl = fakeCoreFetch({
      ...conceptHandlers(CONCEPT_OUTPUT),
      "GET /v1/review/concepts": () => [
        { concept_id: 10, label: "alpha", state: "known", added_at: "", last_viewed_at: null, relevance: 0 },
      ],
      "GET /concepts/marks": () => [
        { concept_id: 10, label: "alpha", state: "known", evidence: "", created_at: "", updated_at: "" },
      ],
    });
    let tabs = PAGE;
    const chrome = fakeChrome({ query: vi.fn(async () => tabs), sendMessage: vi.fn(pageBlocks) });
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(SESSION), fetchImpl));
    await chrome.send({ type: "panel:scanConcepts" });
    const same = (await chrome.send({ type: "panel:review" })) as PanelReply;
    expect(same).toMatchObject({ ok: true, data: [{ conceptId: 10, onPage: true, area: "a" }] });
    tabs = [{ id: 7, url: "https://ex.test/other" }];
    const other = (await chrome.send({ type: "panel:review" })) as PanelReply;
    expect(other).toMatchObject({ ok: true, data: [{ conceptId: 10, onPage: false }] });
  });

  it("scanConcepts reports a page without blocks as an error reply", async () => {
    const chrome = fakeChrome({ query: vi.fn(async () => PAGE), sendMessage: vi.fn(async () => undefined) });
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(SESSION)));
    const reply = (await chrome.send({ type: "panel:scanConcepts" })) as PanelReply;
    expect(reply).toEqual({ ok: true, data: { error: "page cannot be scanned: browser_page", code: "browser_page" } });
  });

  it("chooseConcept, reassignConcept and topicOverview call the core with the topic and word", async () => {
    const fetchImpl = fakeCoreFetch({
      "GET /scan/overview": () =>
        coreReply("GET /scan/overview", { topicId: 5, area: "a", topic: "t", counts: { new: 1, learning: 0, known: 1 }, concepts: [] }),
      "POST /scan/choice": () => coreReply("POST /scan/choice", undefined),
      "POST /scan/reassign": () => coreReply("POST /scan/reassign", undefined),
    });
    const chrome = fakeChrome();
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(SESSION), fetchImpl));
    expect(await chrome.send({ type: "panel:chooseConcept", topicId: 5, word: "alpha", conceptId: 10 })).toEqual({ ok: true });
    expect(await chrome.send({ type: "panel:reassignConcept", topicId: 5, word: "alpha", fromConceptId: 10, toConceptId: 12 })).toEqual({ ok: true });
    const posted = fetchImpl.calls.filter(
      (call) => call.url.pathname.endsWith("/scan/choice") || call.url.pathname.endsWith("/scan/reassign"),
    );
    expect(posted.map((call) => [call.url.pathname.split("/").pop(), call.body])).toEqual([
      ["choice", { topic_id: 5, word: "alpha", concept_id: 10 }],
      ["reassign", { topic_id: 5, word: "alpha", from_concept_id: 10, to_concept_id: 12 }],
    ]);
    const overview = (await chrome.send({ type: "panel:topicOverview", topicId: 5 })) as PanelReply;
    expect(overview).toEqual({
      ok: true,
      data: { topicId: 5, area: "a", topic: "t", counts: { new: 1, learning: 0, known: 1 }, concepts: [] },
    });
  });

  it("a burst of page changes runs one rescan after the debounce, with fake timers", async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn(pageBlocks);
    const chrome = fakeChrome({ query: vi.fn(async () => PAGE), sendMessage });
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(SESSION), conceptFetch(CONCEPT_OUTPUT)));
    await chrome.send({ type: "panel:scanConcepts" });
    const scans = () => sendMessage.mock.calls.filter(([, message]) => message.type === "scan").length;
    expect(sendMessage).toHaveBeenCalledWith(7, { type: "watch" });
    expect(scans()).toBe(1);

    chrome.mutate(7);
    await vi.advanceTimersByTimeAsync(1000);
    chrome.mutate(7);
    await vi.advanceTimersByTimeAsync(1000);
    chrome.mutate(7);
    await vi.advanceTimersByTimeAsync(1499);
    expect(scans()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(scans()).toBe(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(scans()).toBe(2);
  });

  it("sign-out stops the rescan: no further scan and the page is told to unwatch", async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn(pageBlocks);
    const chrome = fakeChrome({ query: vi.fn(async () => PAGE), sendMessage });
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(SESSION), conceptFetch(CONCEPT_OUTPUT)));
    await chrome.send({ type: "panel:scanConcepts" });
    chrome.mutate(7);
    expect(await chrome.send({ type: "panel:disconnect" })).toEqual({ ok: true });
    expect(sendMessage).toHaveBeenCalledWith(7, { type: "unwatch" });
    chrome.mutate(7);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sendMessage.mock.calls.filter(([, message]) => message.type === "scan")).toHaveLength(1);
  });

  it("navigating the watched tab stops its rescan", async () => {
    vi.useFakeTimers();
    const sendMessage = vi.fn(pageBlocks);
    const chrome = fakeChrome({ query: vi.fn(async () => PAGE), sendMessage });
    wireBackground(chrome.api, createBackend(chrome.api, memoryArea(SESSION), conceptFetch(CONCEPT_OUTPUT)));
    await chrome.send({ type: "panel:scanConcepts" });
    chrome.updated(8, { url: "https://other.test/" });
    chrome.updated(7, {});
    chrome.mutate(7);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sendMessage.mock.calls.filter(([, message]) => message.type === "scan")).toHaveLength(2);
    chrome.updated(7, { url: "https://ex.test/next" });
    expect(sendMessage).toHaveBeenCalledWith(7, { type: "unwatch" });
    chrome.mutate(7);
    await vi.advanceTimersByTimeAsync(2000);
    expect(sendMessage.mock.calls.filter(([, message]) => message.type === "scan")).toHaveLength(2);
  });
});

/** First match under the document, piercing the card shadow root. */
const deep = <T extends Element = Element>(selector: string): T | null => queryDeep(document, selector) as T | null;

describe("content script floating UI mount", () => {
  /** Registers the content listener wired to the mounted cards; returns a sender of the background's waiting count. */
  const waitingSender = (ui: Awaited<ReturnType<typeof mountFloatingUi>>): ((count: number) => void) => {
    let listener: ((m: unknown, s: unknown, r: (x: unknown) => void) => boolean | void) | undefined;
    const runtime: RuntimeLike = {
      onMessage: {
        addListener(l) {
          listener = l;
        },
      },
      sendMessage: async () => undefined,
    };
    registerContentScript(runtime, document, undefined, undefined, undefined, (count) =>
      showWaitingParts(ui.cards, count),
    );
    return (count) => void listener?.({ type: "rescan:waiting", count }, {}, () => undefined);
  };

  /** Opens the main card the way a click on the collapsed pin does. */
  const openMainCard = (ui: Awaited<ReturnType<typeof mountFloatingUi>>): void => {
    ui.pin.collapse();
    Array.from(ui.pin.element.querySelectorAll<HTMLButtonElement>(".pinbtn"))
      .find((button) => !button.closest(".pinwrap"))
      ?.click();
  };

  it("the card cross closes the card and leaves the pin as its icon, which opens the card again", async () => {
    document.body.innerHTML = "";
    const runtime = {
      async sendMessage() {
        return { ok: true, data: { areaId: 1, topicId: 1, area: "a", topic: "t", blocks: [] } };
      },
    };
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      openMainCard(ui);
      expect(deep(".card-main")).not.toBeNull();
      deep<HTMLButtonElement>(".card-main .x")?.click();
      // The card is gone, the pin is still there and now shows only its icon.
      expect(deep(".card-main")).toBeNull();
      expect(ui.cards.shadow.contains(ui.pin.element)).toBe(true);
      expect(ui.pin.collapsed).toBe(true);
      expect(ui.pin.element.dataset.screen).toBe("pin-collapsed");
      // Clicking the pin icon opens the card again.
      Array.from(ui.pin.element.querySelectorAll<HTMLButtonElement>(".pinbtn"))
        .find((button) => !button.closest(".pinwrap"))
        ?.click();
      expect(deep(".card-main")).not.toBeNull();
    } finally {
      ui.dispose();
    }
  });

  it("mounts the card stylesheet in the shadow root, mounts the pin and cards into the page, then removes them", async () => {
    document.body.innerHTML = "";
    const styleCount = document.head.querySelectorAll("style").length;
    const sent: unknown[] = [];
    const runtime = {
      async sendMessage(message: unknown) {
        sent.push(message);
        // The card's daily line loads today's session when the main card opens; it needs its own shape.
        if ((message as { type?: string }).type === "panel:studyDaily") return { ok: true, data: { items: [] } };
        return {
          ok: true,
          data: {
            areaId: 1,
            topicId: 1,
            area: "a",
            topic: "t",
            blocks: [
              {
                blockId: "b1",
                concepts: [
                  { word: "x", conceptId: 1, label: "X", definition: "", state: "new", candidates: [] },
                  { word: "y", conceptId: 2, label: "Y", definition: "", state: "known", candidates: [] },
                ],
              },
            ],
          },
        };
      },
    };
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      // The stylesheet lives in the shadow root; the host page head gets none.
      expect(document.head.querySelectorAll("style")).toHaveLength(styleCount);
      const adopted = ui.cards.shadow.adoptedStyleSheets?.[0];
      const shadowCss = adopted
        ? Array.from(adopted.cssRules).map((rule) => rule.cssText).join("\n")
        : (ui.cards.shadow.querySelector("style")?.textContent ?? "");
      expect(shadowCss).toContain(".pinwrap");
      expect(ui.cards.shadow.contains(ui.pin.element)).toBe(true);
      expect(ui.pin.element.classList.contains("kata-float")).toBe(true);

      // The expanded mascot opens the main card and a second press closes it; the collapsed icon opens it too.
      expect(deep(".card-main")).toBeNull();
      ui.pin.element.querySelector<HTMLButtonElement>(".pinwrap .pinbtn")?.click();
      expect(deep(".card-main")).not.toBeNull();
      ui.pin.element.querySelector<HTMLButtonElement>(".pinwrap .pinbtn")?.click();
      expect(deep(".card-main")).toBeNull();
      ui.pin.collapse();
      Array.from(ui.pin.element.querySelectorAll<HTMLButtonElement>(".pinbtn"))
        .find((button) => !button.closest(".pinwrap"))
        ?.click();
      expect(deep(".card-main")).not.toBeNull();
      // Scan asks the background and shows the counts.
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      await vi.waitFor(() => expect(deep(".card-scan .status.done")).not.toBeNull());
      // The scan also asks for a joke to show while it runs; the joke waits for its due check, so the order is not fixed.
      // Opening the main card also loads the daily line's session.
      // Opening the main card also asks whether the page has a stored scan; that lookup is not counted here.
      const counted = sent
        .map((message) => (message as { type: string }).type)
        .filter((type) => type !== "panel:storedScan")
        .sort();
      expect(counted).toEqual(["panel:nextJoke", "panel:scanConcepts", "panel:studyDaily"]);
      expect(deep(".card-scan .status")?.textContent).toContain("2");

      // The background's waiting count (sent by the content listener) opens the prompt with the changed-parts copy.
      const sendWaiting = waitingSender(ui);
      sendWaiting(2);
      await vi.waitFor(() => expect(deep(".page-changed")).not.toBeNull());
      expect(deep(".page-changed .page-changed-action")?.textContent).toContain("Scan changed parts");
      sendWaiting(0);
      expect(deep(".page-changed")).toBeNull();
    } finally {
      ui.dispose();
      try {
        // dispose must take down the pin and the shadow host by itself.
        expect(ui.cards.shadow.contains(ui.pin.element)).toBe(false);
        expect(document.head.querySelectorAll("style")).toHaveLength(styleCount);
      } finally {
        document.head.querySelectorAll("style").forEach((style, index) => {
          if (index >= styleCount) style.remove();
        });
      }
    }
    expect(deep(".kata-card-host")).toBeNull();
  });

  it("a page change alone drops the study match and shows no prompt", async () => {
    document.body.innerHTML = "";
    const runtime = {
      async sendMessage(message: unknown) {
        // The card's daily line loads today's session when the main card opens; it needs its own shape.
        if ((message as { type?: string }).type === "panel:studyDaily") return { ok: true, data: { items: [] } };
        return {
          ok: true,
          data: {
            areaId: 1,
            topicId: 1,
            area: "a",
            topic: "t",
            blocks: [
              {
                blockId: "b1",
                concepts: [{ word: "x", conceptId: 1, label: "X", definition: "", state: "new", candidates: [] }],
              },
            ],
          },
        };
      },
    };
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      openMainCard(ui);
      // The scan starts the page watcher that drops the study match on every page change.
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      await vi.waitFor(() => expect(deep(".card-scan .status.done")).not.toBeNull());
      const drop = vi.spyOn(ui.cards, "dropStudyMatch");
      document.body.append(document.createElement("p"));
      await vi.waitFor(() => expect(drop).toHaveBeenCalledTimes(1));
      // The drop alone opens no prompt: the prompt waits for the background's waiting count.
      expect(deep(".page-changed")).toBeNull();
    } finally {
      ui.dispose();
    }
  });

  it("the waiting count opens and closes the prompt", async () => {
    document.body.innerHTML = "";
    const ui = await mountFloatingUi(document, memoryArea(), { sendMessage: async () => ({ ok: true, data: {} }) });
    try {
      const sendWaiting = waitingSender(ui);
      sendWaiting(3);
      await vi.waitFor(() => expect(deep(".page-changed")).not.toBeNull());
      sendWaiting(0);
      expect(deep(".page-changed")).toBeNull();
    } finally {
      ui.dispose();
    }
  });

  it("summary button sends the page text to the background and shows the summary", async () => {
    document.body.innerHTML = "";
    const sent: unknown[] = [];
    const runtime = {
      async sendMessage(message: unknown) {
        sent.push(message);
        if ((message as { type: string }).type === "panel:requestSummary") {
          return { ok: true, data: { status: "done", summary: "A page about TCP." } };
        }
        return {
          ok: true,
          data: {
            blocks: [
              {
                blockId: "b1",
                concepts: [{ word: "x", conceptId: 1, label: "X", definition: "", state: "new", candidates: [] }],
              },
            ],
          },
        };
      },
    };
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      ui.pin.collapse();
      Array.from(ui.pin.element.querySelectorAll<HTMLButtonElement>(".pinbtn"))
        .find((button) => !button.closest(".pinwrap"))
        ?.click();
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      await vi.waitFor(() => expect(deep(".card-scan .status.done")).not.toBeNull());
      deep<HTMLButtonElement>(".card-scan .back")?.click();
      deep<HTMLButtonElement>(".card-main .summary")?.click();
      await vi.waitFor(() => expect(deep(".card-summary")?.textContent).toContain("A page about TCP."));
      const request = sent.find((message) => (message as { type: string }).type === "panel:requestSummary");
      expect(request).toEqual(expect.objectContaining({ type: "panel:requestSummary", url: document.location.href }));
    } finally {
      ui.dispose();
    }
    expect(deep(".kata-card-host")).toBeNull();
  });

  it("stop ends a running scan: the float returns to idle and the late scan reply changes nothing", async () => {
    document.body.innerHTML = "";
    const sent: unknown[] = [];
    let answerScan: ((reply: unknown) => void) | undefined;
    let scanReply: Promise<unknown> | undefined;
    const runtime = {
      async sendMessage(message: unknown) {
        sent.push(message);
        const type = (message as { type: string }).type;
        if (type === "panel:scanConcepts") {
          scanReply = new Promise((resolve) => {
            answerScan = resolve;
          });
          return scanReply;
        }
        // The background ends the scan with its cancelled error reply.
        if (type === "panel:scanCancel") answerScan?.({ ok: true, data: { error: "scan cancelled" } });
        return { ok: true, data: null };
      },
    };
    const scanRunning = (): boolean => deep(".card-scan .status.scanning") !== null;
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      ui.pin.collapse();
      Array.from(ui.pin.element.querySelectorAll<HTMLButtonElement>(".pinbtn"))
        .find((button) => !button.closest(".pinwrap"))
        ?.click();
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      await vi.waitFor(() => expect(scanRunning()).toBe(true));
      deep<HTMLButtonElement>(".card-scan .stop")?.click();
      await vi.waitFor(() => expect(scanRunning()).toBe(false));
      expect(sent).toContainEqual({ type: "panel:scanCancel" });
      // Wait for the cancelled scan's reply, then for the card to handle it; it must not turn the card to done or failed.
      await scanReply;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(scanRunning()).toBe(false);
      expect(deep(".card-scan .status.done")).toBeNull();
    } finally {
      ui.dispose();
    }
    expect(deep(".kata-card-host")).toBeNull();
  });

  /** Mounts a card with a finished scan, so the summary button is enabled. */
  async function mountScannedCard(summaryReply: () => Promise<unknown>) {
    document.body.innerHTML = "";
    const runtime = {
      async sendMessage(message: unknown) {
        if ((message as { type: string }).type === "panel:requestSummary") return summaryReply();
        if ((message as { type: string }).type === "panel:nextJoke") return { ok: true, data: null };
        return {
          ok: true,
          data: {
            blocks: [
              {
                blockId: "b1",
                concepts: [{ word: "x", conceptId: 1, label: "X", definition: "", state: "new", candidates: [] }],
              },
            ],
          },
        };
      },
    };
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    ui.pin.collapse();
    Array.from(ui.pin.element.querySelectorAll<HTMLButtonElement>(".pinbtn"))
      .find((button) => !button.closest(".pinwrap"))
      ?.click();
    deep<HTMLButtonElement>(".card-main .scan")?.click();
    await vi.waitFor(() => expect(deep(".card-scan .status.done")).not.toBeNull());
    deep<HTMLButtonElement>(".card-scan .back")?.click();
    return ui;
  }

  it("a summary reply that arrives after the card was closed is dropped", async () => {
    let release: () => void = () => undefined;
    const summaryGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ui = await mountScannedCard(async () => {
      await summaryGate;
      return { ok: true, data: { status: "done", summary: "Late summary." } };
    });
    try {
      deep<HTMLButtonElement>(".card-main .summary")?.click();
      await vi.waitFor(() => expect(deep(".card-summary .loading")).not.toBeNull());
      ui.cards.close();
      expect(deep(".kata-card-host .card")).toBeNull();
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(deep(".card-summary")).toBeNull();
    } finally {
      ui.dispose();
    }
  });

  it("a summary failure with a code shows that code's message in the summary card", async () => {
    const ui = await mountScannedCard(async () => ({
      ok: true,
      data: { failed: true, reason: "too_large", detail: [] },
    }));
    try {
      deep<HTMLButtonElement>(".card-main .summary")?.click();
      await vi.waitFor(() => expect(deep(".card-summary .error")).not.toBeNull());
      expect(deep(".card-summary .error")?.textContent).toBe(failureMessage("too_large").message);
    } finally {
      ui.dispose();
    }
  });

  it("the panel button messages the background, quiz opens the on-page quiz, focus is undoable from the pin, a scan shows a joke", async () => {
    document.body.innerHTML = "";
    const sent: unknown[] = [];
    const runtime = {
      async sendMessage(message: unknown) {
        sent.push(message);
        const type = (message as { type: string }).type;
        if (type === "panel:nextJoke") return { ok: true, data: { text: "A joke." } };
        if (type === "panel:miniQuiz")
          return {
            ok: true,
            data: [
              {
                id: 1,
                question: "What is a kata?",
                choices: ["a practised form", "a bird"],
                source_url: "https://example.test/kata",
                tier: 1,
                licence: "CC-BY",
              },
            ],
          };
        // The scan reply waits until the test has seen the joke cloud.
        await scanGate;
        return { ok: true, data: { blocks: [] } };
      },
    };
    let openGate: () => void = () => undefined;
    const scanGate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      ui.pin.collapse();
      Array.from(ui.pin.element.querySelectorAll<HTMLButtonElement>(".pinbtn"))
        .find((button) => !button.closest(".pinwrap"))
        ?.click();
      deep<HTMLButtonElement>(".card-main .open-panel")?.click();
      expect(sent.filter((m) => (m as { type: string }).type === "card:openPanel")).toHaveLength(1);

      // Quiz me opens the on-page quiz in the card shadow root and asks for the mini quiz; it sends no open-panel message.
      deep<HTMLButtonElement>(".card-main .quiz")?.click();
      await vi.waitFor(() => expect(deep(".card-quiz")?.textContent).toContain("What is a kata?"));
      expect(sent).toContainEqual({
        type: "panel:miniQuiz",
        scope: { kind: "page", pageUrl: document.location.href },
      });
      expect(sent.filter((m) => (m as { type: string }).type === "card:openPanel")).toHaveLength(1);
      deep<HTMLButtonElement>(".card-quiz .stop")?.click();
      expect(deep(".card-main")).not.toBeNull();

      deep<HTMLButtonElement>(".card-main .scan")?.click();
      await vi.waitFor(() => expect(sent).toContainEqual({ type: "panel:nextJoke" }));
      await vi.waitFor(() => expect(deep(".joke-cloud .joke")?.textContent).toBe("A joke."));
      openGate();
      // The scan result replaces the card and the cloud.
      await vi.waitFor(() => expect(deep(".joke-cloud")).toBeNull());

      // Focus on is undoable from the pin's Undo button; nothing to undo before.
      deep<HTMLButtonElement>(".card-scan .back")?.click();
      const undo = () => ui.pin.element.querySelector<HTMLButtonElement>(".pin-undo");
      expect(undo()?.disabled).toBe(true);
      deep<HTMLButtonElement>(".card-main .focus")?.click();
      deep<HTMLButtonElement>(".focus-confirm .turn-on")?.click();
      expect(deep(".card-main .focus.on")).not.toBeNull();
      // The Undo label refreshes when the change is recorded, with no menu to open first.
      expect(undo()?.disabled).toBe(false);
      expect(undo()?.title).toMatch(/^Undo: /);
      undo()?.click();
      expect(deep(".card-main .focus.on")).toBeNull();
    } finally {
      ui.dispose();
    }
  });

  it("a joke that arrives after the card was closed mid-scan is dropped", async () => {
    document.body.innerHTML = "";
    let release: () => void = () => undefined;
    const jokeGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runtime = {
      async sendMessage(message: unknown) {
        if ((message as { type: string }).type === "panel:nextJoke") {
          await jokeGate;
          return { ok: true, data: { text: "Late joke." } };
        }
        return new Promise(() => undefined);
      },
    };
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      ui.cards.open();
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      ui.cards.close();
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(deep(".joke-cloud")).toBeNull();
    } finally {
      ui.dispose();
    }
  });

  it("a joke that arrives after the user moved on to Summary mid-scan is dropped", async () => {
    document.body.innerHTML = "";
    let release: () => void = () => undefined;
    const jokeGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runtime = {
      async sendMessage(message: unknown) {
        if ((message as { type: string }).type === "panel:nextJoke") {
          await jokeGate;
          return { ok: true, data: { text: "Late joke." } };
        }
        // The page has no stored scan, so Summary shows the scan-first text without waiting on the scan.
        if ((message as { type: string }).type === "panel:storedScan") return { ok: true, data: false };
        return new Promise(() => undefined);
      },
    };
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      ui.cards.open();
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      ui.cards.open();
      deep<HTMLButtonElement>(".card-main .summary")?.click();
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(deep(".card-summary")).not.toBeNull();
      expect(deep(".joke-cloud")).toBeNull();
    } finally {
      ui.dispose();
    }
  });

  it("asks for no joke while focus mode is on", async () => {
    document.body.innerHTML = "";
    const sent: unknown[] = [];
    const runtime = {
      async sendMessage(message: unknown) {
        sent.push(message);
        return { ok: true, data: { blocks: [] } };
      },
    };
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      ui.cards.open();
      deep<HTMLButtonElement>(".card-main .focus")?.click();
      deep<HTMLButtonElement>(".focus-confirm .turn-on")?.click();
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      await vi.waitFor(() => expect(sent).toContainEqual({ type: "panel:scanConcepts" }));
      expect(sent).not.toContainEqual({ type: "panel:nextJoke" });
    } finally {
      ui.dispose();
    }
  });

  it("shows a scan status that arrives before mountPin resolves without throwing", async () => {
    document.body.innerHTML = "";
    const actualMountPin = (await vi.importActual<typeof PinModule>("../src/ui/card/pin")).mountPin;
    const runtime = {
      async sendMessage() {
        return {
          ok: true,
          data: {
            areaId: 1,
            topicId: 1,
            area: "a",
            topic: "t",
            blocks: [
              {
                blockId: "b1",
                concepts: [
                  { word: "x", conceptId: 1, label: "X", definition: "", state: "new", candidates: [] },
                  { word: "y", conceptId: 2, label: "Y", definition: "", state: "known", candidates: [] },
                ],
              },
            ],
          },
        };
      },
    };
    // The bar starts no scan any more: the card does, so the mount runs with no scan pending.
    vi.mocked(mountPin).mockImplementationOnce(async (shadow, store, options) => actualMountPin(shadow, store, options));
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      expect(ui.pin.element.isConnected).toBe(true);
      expect(deep(".card-scan")).toBeNull();
    } finally {
      ui.dispose();
    }
  });

  it("removes what it added and rejects when the pin position cannot be read", async () => {
    document.body.innerHTML = "";
    const styleCount = document.head.querySelectorAll("style").length;
    const load = vi.spyOn(PinPositionStore.prototype, "load").mockRejectedValue(new Error("storage down"));
    try {
      await expect(
        mountFloatingUi(document, memoryArea(), { async sendMessage() { return undefined; } } as never),
      ).rejects.toThrow("storage down");
    } finally {
      load.mockRestore();
    }
    expect(document.head.querySelectorAll("style")).toHaveLength(styleCount);
    expect(document.body.children).toHaveLength(0);
  });

  it("shows chunk n of m with the provider and model after two progress messages, and stop still cancels", async () => {
    document.body.innerHTML = "";
    const sent: unknown[] = [];
    let progress: ((message: unknown) => void) | undefined;
    let answerScan: ((reply: unknown) => void) | undefined;
    const runtime = {
      onMessage: {
        addListener(listener: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void) {
          progress = (message) => listener(message, {}, () => undefined);
        },
      },
      async sendMessage(message: unknown) {
        sent.push(message);
        const type = (message as { type: string }).type;
        if (type === "panel:scanConcepts") return new Promise((resolve) => (answerScan = resolve));
        if (type === "panel:scanCancel") answerScan?.({ ok: true, data: { error: "scan cancelled" } });
        return { ok: true, data: null };
      },
    };
    const progressMessage = (index: number): ScanProgressMessage => ({
      type: "scan:progress",
      chunkId: index,
      state: "running",
      index,
      position: index + 1,
      total: 5,
      provider: "local",
      model: "m1",
    });
    const scanStatus = (): string | undefined => deep(".card-scan .status")?.className.split(" ")[1];
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      openMainCard(ui);
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      await vi.waitFor(() => expect(scanStatus()).toBe("scanning"));
      progress?.(progressMessage(0));
      progress?.(progressMessage(1));
      await vi.waitFor(() => expect(deep(".card-scan .status")?.textContent).toBe("Scanning part 2 of 5"));
      expect(deep(".card-scan")?.textContent).toContain("local");
      expect(deep(".card-scan")?.textContent).toContain("m1");
      deep<HTMLButtonElement>(".card-scan .stop")?.click();
      expect(sent).toContainEqual({ type: "panel:scanCancel" });
    } finally {
      ui.dispose();
    }
  });

  it("keeps the pin running after a failed chunk, and shows failed only when every chunk failed", async () => {
    document.body.innerHTML = "";
    let progress: ((message: unknown) => void) | undefined;
    let answerScan: ((reply: unknown) => void) | undefined;
    const runtime = {
      onMessage: {
        addListener(listener: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void) {
          progress = (message) => listener(message, {}, () => undefined);
        },
      },
      async sendMessage(message: unknown) {
        if ((message as { type: string }).type === "panel:scanConcepts") {
          return new Promise((resolve) => (answerScan = resolve));
        }
        return { ok: true, data: null };
      },
    };
    const scanStatus = (): string | undefined => deep(".card-scan .status")?.className.split(" ")[1];
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      openMainCard(ui);
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      await vi.waitFor(() => expect(scanStatus()).toBe("scanning"));
      progress?.({ type: "scan:progress", chunkId: 0, state: "failed", index: 0, position: 1, total: 2, failedCode: "relay_timeout" });
      progress?.({ type: "scan:progress", chunkId: 1, state: "running", index: 1, position: 2, total: 2 });
      await vi.waitFor(() => expect(deep(".card-scan .status")?.textContent).toBe("Scanning part 2 of 2"));
      expect(scanStatus()).toBe("scanning");
      answerScan?.({
        ok: true,
        data: {
          blocks: [{ skipped: false, concepts: [{ state: "new" }] }],
          chunks: [
            { chunkId: 0, state: "failed" },
            { chunkId: 1, state: "done" },
          ],
        },
      });
      await vi.waitFor(() => expect(scanStatus()).toBe("done"));
    } finally {
      ui.dispose();
    }
  });

  it("ends the pin as done when every chunk is final, and failed when the reply has only failed chunks", async () => {
    document.body.innerHTML = "";
    let progress: ((message: unknown) => void) | undefined;
    let answerScan: ((reply: unknown) => void) | undefined;
    const runtime = {
      onMessage: {
        addListener(listener: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void) {
          progress = (message) => listener(message, {}, () => undefined);
        },
      },
      async sendMessage(message: unknown) {
        if ((message as { type: string }).type === "panel:scanConcepts") {
          return new Promise((resolve) => (answerScan = resolve));
        }
        return { ok: true, data: null };
      },
    };
    const scanStatus = (): string | undefined => deep(".card-scan .status")?.className.split(" ")[1];
    const ui = await mountFloatingUi(document, memoryArea(), runtime);
    try {
      openMainCard(ui);
      deep<HTMLButtonElement>(".card-main .scan")?.click();
      await vi.waitFor(() => expect(scanStatus()).toBe("scanning"));
      progress?.({ type: "scan:progress", chunkId: 0, state: "failed", index: 0, total: 2, failedCode: "relay_timeout" });
      progress?.({ type: "scan:progress", chunkId: 1, state: "failed", index: 1, total: 2, failedCode: "relay_timeout" });
      answerScan?.({
        ok: true,
        data: {
          blocks: [],
          chunks: [
            { chunkId: 0, state: "failed" },
            { chunkId: 1, state: "failed" },
          ],
        },
      });
      // The error state is the shared error banner, not a status line.
      await vi.waitFor(() => expect(deep(".card-scan .banner.err")).not.toBeNull());
    } finally {
      ui.dispose();
    }
  });
});

describe("screen registry", () => {
  it("has an entry for every panel tab and settings page id in the inventory", () => {
    const pageIds = INVENTORY.filter((s) => s.surface === "panel tab" || s.surface === "settings page").map((s) => s.id);
    expect(pageIds).toHaveLength(29);
    for (const id of pageIds) {
      expect(typeof SCREENS[id as keyof typeof SCREENS], `no registry entry for ${id}`).toBe("function");
    }
  });
});

describe("pinScanState", () => {
  it("maps each card scan status to the float scan state", () => {
    const counts = { new: 1, learning: 2, known: 3 };
    expect(pinScanState({ kind: "scanning" })).toEqual({ status: "running" });
    expect(pinScanState({ kind: "scanning", progress: { chunk: 2, total: 5, provider: "local", model: "m1" } })).toEqual({
      status: "running",
      chunk: 2,
      total: 5,
      provider: "local",
      model: "m1",
    });
    expect(pinScanState({ kind: "done", counts })).toEqual({ status: "done" });
    expect(pinScanState({ kind: "empty" })).toEqual({ status: "done" });
    expect(pinScanState({ kind: "error" })).toEqual({ status: "failed" });
    expect(pinScanState({ kind: "serverDown" })).toEqual({ status: "failed" });
  });
});
