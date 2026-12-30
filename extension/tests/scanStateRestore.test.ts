import { afterEach, describe, expect, it, vi } from "vitest";
import { createBackend } from "../src/backgroundBackend";
import { EXAM_MODE_KEY } from "../src/examMode";
import type { ConceptScanResult } from "../src/conceptScan";
import { createScanStateStore, type ScanStateEntry } from "../src/scanStateStore";
import { SETTINGS_KEYS } from "../src/settingsStore";
import type { ChromeLike, ScanResponse } from "../src/messages";
import type { StorageArea } from "../src/tokenStore";

const TAB = 7;
const ORIGIN = "https://ex.test";
const PAGE_URL = `${ORIGIN}/lesson`;
const CLASSIFICATION = { area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] };
const TEXTS = [0, 1, 2].map((index) => `Paragraph ${index} about the lesson.`);

const idOf = (text: string): string => `id:${text}`;

function memoryArea(items: Record<string, unknown>): StorageArea & { data: Record<string, unknown> } {
  const data = { ...items };
  return {
    data,
    get: (key: string) => Promise.resolve({ [key]: data[key] }),
    set: (update: Record<string, unknown>) => {
      Object.assign(data, update);
      return Promise.resolve();
    },
    remove: (key: string) => {
      delete data[key];
      return Promise.resolve();
    },
  } as unknown as StorageArea & { data: Record<string, unknown> };
}

/** A storage area with a session, the given rescan limit and, with `listed`, the page's site on the auto-scan list. */
function signedInArea(limit = 5, listed = false) {
  return memoryArea({
    "kata.session": { baseUrl: "https://core.test", token: "tok" },
    [SETTINGS_KEYS.rescanAutoParts]: limit,
    ...(listed ? { [SETTINGS_KEYS.autoScanSites]: [ORIGIN] } : {}),
  });
}

/** A core that records the texts of every queued extract job and keeps the marks of the finished ones. */
function fakeCore() {
  const sent: string[][] = [];
  const outputs = new Map<number, { id: number; text: string }[]>();
  const marked = new Set<string>();
  /** A job whose block text is in here never ends. */
  const stuck = new Set<string>();
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
  const concept = (text: string) => ({ word: text, conceptId: 1, label: text, definition: "", state: "known", candidates: [] });
  const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    if (init?.method === "POST" && url.endsWith("/jobs")) {
      const { payload } = JSON.parse(String(init.body)) as { payload: string };
      const { blocks } = JSON.parse(payload) as { blocks: { id: number; text: string }[] };
      sent.push(blocks.map((block) => block.text));
      outputs.set(sent.length, blocks);
      return Promise.resolve(json({ id: sent.length }));
    }
    const status = /\/jobs\/(\d+)$/.exec(url);
    if (status && init?.method !== "DELETE") {
      const blocks = outputs.get(Number(status[1])) ?? [];
      if (blocks.some((block) => stuck.has(block.text))) return Promise.resolve(json({ status: "running", topic: null, known: null }));
      for (const block of blocks) marked.add(block.text);
      return Promise.resolve(
        json({
          status: "done",
          topic: null,
          known: null,
          output: { area_id: 3, topic_id: 7, blocks: blocks.map((block) => ({ blockId: block.id, concepts: [concept(block.text)] })) },
        }),
      );
    }
    if (url.includes("/scan/classification")) return Promise.resolve(json(CLASSIFICATION));
    if (url.includes("/scan/marks")) {
      return Promise.resolve(
        json({
          area_id: 3,
          topic_id: 7,
          area: "Networking",
          topic: "Transport",
          blocks: [...marked].map((text) => ({
            block_hash: idOf(text),
            concepts: [{ word: text, concept_id: 1, label: text, definition: "", state: "known", also_known_as: [] }],
          })),
        }),
      );
    }
    return Promise.resolve(json({ detail: "not in fake" }, 404));
  });
  return { sent, stuck, fetchImpl: fetchImpl as unknown as typeof fetch };
}

/** A tab on the page, whose texts the test edits, and every message sent to it. */
function fakeTab(texts: readonly string[] = TEXTS) {
  const page = { texts: [...texts] };
  const messages: { type: string; results?: { blockId: string }[]; count?: number }[] = [];
  const scans: { explicit?: boolean }[] = [];
  const api = {
    tabs: {
      query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
      sendMessage(_tabId: number, message: { type: string; explicit?: boolean }) {
        messages.push(message);
        if (message.type !== "scan") return Promise.resolve(undefined);
        scans.push(message);
        const blocks = page.texts.map((text) => ({ id: idOf(text), text }));
        return Promise.resolve({ url: PAGE_URL, blocks } as ScanResponse);
      },
    },
    runtime: { sendMessage: () => Promise.resolve(undefined) },
    // Sign-out unregisters the bridge content script.
    scripting: { unregisterContentScripts: () => Promise.resolve() },
  } as unknown as ChromeLike;
  return { api, page, messages, scans };
}

/** Lets every queued job poll and storage write run. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(5000);
}

async function done<T>(work: Promise<T>): Promise<T> {
  await settle();
  return work;
}

/** A backend built anew over `area`: what a restarted background process has. */
function world(area = signedInArea(), tab = fakeTab(), core = fakeCore()) {
  const open = () => createBackend(tab.api, area, core.fetchImpl);
  return { area, tab, core, open };
}

/** Scans the page with one backend and drops it, leaving only the stored state; the jobs sent so far are forgotten. */
async function scannedThenStopped(limit = 5, listed = false) {
  vi.useFakeTimers();
  const set = world(signedInArea(limit, listed));
  const backend = set.open();
  await done(backend.scanConcepts());
  backend.tabNavigated(TAB);
  set.core.sent.length = 0;
  set.tab.messages.length = 0;
  set.tab.scans.length = 0;
  return set;
}

const stored = (area: StorageArea): Promise<ScanStateEntry | null> => createScanStateStore(area).read(PAGE_URL);

const statesOf = (entry: ScanStateEntry | null): string[] => (entry?.parts ?? []).map((part) => part.state);

const wordsOf = (page: ConceptScanResult): string[] => page.blocks.flatMap((block) => block.concepts.map((concept) => concept.word)).sort();

const highlighted = (tab: ReturnType<typeof fakeTab>): string[] =>
  (tab.messages.filter((message) => message.type === "highlight").at(-1)?.results ?? []).map((result) => result.blockId).sort();

/** The scans a test left open: each is stopped at its end, because the running scans are module state. */
const openScans: AbortController[] = [];

function scanSignal(): AbortSignal {
  const controller = new AbortController();
  openScans.push(controller);
  return controller.signal;
}

afterEach(async () => {
  if (openScans.length > 0) {
    for (const controller of openScans.splice(0)) controller.abort();
    // Past every poll wait and job time limit, so no scan outlives its test.
    await vi.advanceTimersByTimeAsync(3_600_000);
  }
  vi.useRealTimers();
});

describe("scan state across a restart", () => {
  it("a scan stopped halfway leaves its finished parts stored", async () => {
    vi.useFakeTimers();
    const { area, core, open } = world();
    core.stuck.add(TEXTS[2] ?? "");

    void open().scanConcepts(scanSignal());
    await settle();

    expect(statesOf(await stored(area))).toEqual(["done", "done", "running"]);
  });

  it("a page is watched again after a restart", async () => {
    const { tab, open } = await scannedThenStopped();
    const backend = open();

    await done(backend.pageReady(TAB, PAGE_URL));

    expect(tab.messages.map((message) => message.type)).toContain("watch");
    backend.tabNavigated(TAB);
  });

  it("an interrupted part comes back failed and its retry runs one job", async () => {
    vi.useFakeTimers();
    const { core, open } = world();
    core.stuck.add(TEXTS[2] ?? "");
    void open().scanConcepts(scanSignal());
    await settle();
    core.stuck.clear();
    core.sent.length = 0;
    const backend = open();
    await done(backend.pageReady(TAB, PAGE_URL));
    expect(core.sent).toEqual([]);

    const retried = await done(backend.retryScanChunk(2));

    expect(retried).toEqual(expect.objectContaining({ state: "done" }));
    expect(core.sent).toEqual([[TEXTS[2]]]);
    backend.tabNavigated(TAB);
  });

  it("a part retry with nothing watched restores the page first", async () => {
    const { area, core, open } = await scannedThenStopped();
    const entry = await stored(area);
    if (entry === null) throw new Error("nothing stored");
    await createScanStateStore(area).write({ ...entry, parts: entry.parts.map((part) => ({ ...part, state: "running" })) });
    const backend = open();

    const retried = await done(backend.retryScanChunk(1));

    expect(retried).toEqual(expect.objectContaining({ state: "done" }));
    expect(core.sent).toEqual([[TEXTS[1]]]);
    backend.tabNavigated(TAB);
  });

  it("a page ready during a running scan restores nothing", async () => {
    vi.useFakeTimers();
    const { core, tab, open } = world();
    core.stuck.add(TEXTS[2] ?? "");
    const backend = open();
    void backend.scanConcepts(scanSignal());
    await settle();
    tab.messages.length = 0;

    await done(backend.pageReady(TAB, PAGE_URL));

    expect(tab.messages.map((message) => message.type)).not.toContain("watch");
    expect(core.sent).toHaveLength(3);
  });

  it("a page change after a restart restores the page and sends the changed block", async () => {
    const { tab, core, open } = await scannedThenStopped(5, true);
    tab.page.texts[1] = "Changed text.";
    const backend = open();

    backend.pageMutated(TAB);
    await settle();

    expect(core.sent).toEqual([["Changed text."]]);
    backend.tabNavigated(TAB);
  });

  it("an unchanged page sends nothing after a restart", async () => {
    const { core, open } = await scannedThenStopped();
    const backend = open();

    await done(backend.pageReady(TAB, PAGE_URL));

    expect(core.sent).toEqual([]);
    backend.tabNavigated(TAB);
  });

  it("one changed block after a restart sends one job and shows its marks", async () => {
    const { tab, core, open } = await scannedThenStopped(5, true);
    tab.page.texts[1] = "Changed text.";
    const backend = open();

    await done(backend.pageReady(TAB, PAGE_URL));

    expect(core.sent).toEqual([["Changed text."]]);
    expect(highlighted(tab)).toEqual([idOf(TEXTS[0] ?? ""), idOf("Changed text."), idOf(TEXTS[2] ?? "")].sort());
    backend.tabNavigated(TAB);
  });

  it("a large change after a restart waits for a yes", async () => {
    const { tab, core, open } = await scannedThenStopped(1, true);
    tab.page.texts[0] = "Changed first.";
    tab.page.texts[1] = "Changed second.";
    const backend = open();

    await done(backend.pageReady(TAB, PAGE_URL));

    expect(core.sent).toEqual([]);
    expect(tab.messages.filter((message) => message.type === "rescan:waiting").map((message) => message.count)).toEqual([2]);
    backend.tabNavigated(TAB);
  });

  it("a restored person-started scan reads the page as explicit", async () => {
    const { area, tab, open } = await scannedThenStopped();
    expect((await stored(area))?.startedByPerson).toBe(true);
    const backend = open();

    await done(backend.pageReady(TAB, PAGE_URL));

    // The restore and the check read the page; the mark restore that follows is not a scan.
    expect(tab.scans.slice(0, 2).map((scan) => scan.explicit)).toEqual([true, true]);
    backend.tabNavigated(TAB);
  });

  it("a retry after a restart keeps the other marks", async () => {
    const { open } = await scannedThenStopped();
    const backend = open();
    await done(backend.pageReady(TAB, PAGE_URL));

    await done(backend.retryScanChunk(1));
    const page = await done(backend.scanChangedParts());

    expect(wordsOf(page as ConceptScanResult)).toEqual([...TEXTS].sort());
    backend.tabNavigated(TAB);
  });

  it("sign-out clears the scan state", async () => {
    const { area, open } = await scannedThenStopped();
    expect(await stored(area)).not.toBeNull();

    await done(open().disconnect());

    expect(await stored(area)).toBeNull();
  });

  it("exam mode restores nothing", async () => {
    const { area, tab, core, open } = await scannedThenStopped();
    tab.page.texts[1] = "Changed text.";
    area.data[EXAM_MODE_KEY] = { sessionId: "exam", startedAt: Date.now(), lastActivityAt: Date.now(), idleTimeoutSeconds: 3600 };
    const backend = open();
    const reply = backend.scanChangedParts();

    await expect(done(reply)).resolves.toEqual(expect.objectContaining({ code: "exam_mode" }));

    expect(core.sent).toEqual([]);
    expect(tab.messages.map((message) => message.type)).not.toContain("watch");
  });
});

describe("the automatic scan of a listed site", () => {
  it("a first visit to a listed site scans the whole page and leaves the limit unused", async () => {
    vi.useFakeTimers();
    const { area, core, open } = world(signedInArea(0, true));
    const backend = open();

    await done(backend.autoScanPage(TAB, PAGE_URL));

    expect(core.sent.map((blocks) => blocks[0])).toEqual(TEXTS);
    expect((await stored(area))?.sentWithoutAsking).toEqual([]);
    backend.tabNavigated(TAB);
  });

  it("an automatic scan of a listed site sends only the changed blocks", async () => {
    const { tab, core, open } = await scannedThenStopped(5, true);
    tab.page.texts[2] = "Changed text.";
    const backend = open();

    await done(backend.autoScanPage(TAB, PAGE_URL));

    expect(core.sent).toEqual([["Changed text."]]);
    backend.tabNavigated(TAB);
  });

  it("a listed page load without changes sends nothing", async () => {
    const { core, open } = await scannedThenStopped(5, true);
    const backend = open();

    await done(backend.autoScanPage(TAB, PAGE_URL));

    expect(core.sent).toEqual([]);
    backend.tabNavigated(TAB);
  });

  it.each(["page ready first", "automatic scan first"])("page ready and the automatic scan of one load queue one job for one changed block: %s", async (order) => {
    const { area, tab, core, open } = await scannedThenStopped(5, true);
    tab.page.texts[1] = "Changed text.";
    const backend = open();
    const ready = () => backend.pageReady(TAB, PAGE_URL);
    const auto = () => backend.autoScanPage(TAB, PAGE_URL);
    const calls = order === "page ready first" ? [ready, auto] : [auto, ready];

    await done(Promise.all(calls.map((call) => call())));

    expect(core.sent).toEqual([["Changed text."]]);
    expect((await stored(area))?.sentWithoutAsking).toEqual([1]);
    backend.tabNavigated(TAB);
  });
});

describe("a restored page outside the auto-scan sites", () => {
  it("a restart on an unlisted origin restores the page, sends nothing and reports the waiting count", async () => {
    const { tab, core, open } = await scannedThenStopped();
    tab.page.texts[1] = "Changed text.";
    const backend = open();

    await done(backend.pageReady(TAB, PAGE_URL));

    expect(tab.messages.map((message) => message.type)).toContain("watch");
    expect(core.sent).toEqual([]);
    expect(tab.messages.filter((message) => message.type === "rescan:waiting").map((message) => message.count)).toEqual([1]);
    backend.tabNavigated(TAB);
  });

  it("a page change on an unlisted origin after a restart sends nothing", async () => {
    const { tab, core, open } = await scannedThenStopped();
    tab.page.texts[1] = "Changed text.";
    const backend = open();

    backend.pageMutated(TAB);
    await settle();

    expect(core.sent).toEqual([]);
    backend.tabNavigated(TAB);
  });

  it("a yes on an unlisted origin after a restart scans the waiting parts", async () => {
    const { tab, core, open } = await scannedThenStopped();
    tab.page.texts[1] = "Changed text.";
    const backend = open();
    await done(backend.pageReady(TAB, PAGE_URL));

    await done(backend.scanChangedParts());

    expect(core.sent).toEqual([["Changed text."]]);
    backend.tabNavigated(TAB);
  });

  it("a change after a cold yes on an unlisted origin waits for another yes", async () => {
    const { tab, core, open } = await scannedThenStopped();
    tab.page.texts[1] = "Changed text.";
    const backend = open();
    await done(backend.scanChangedParts());
    core.sent.length = 0;
    tab.page.texts[2] = "Later change.";

    backend.pageMutated(TAB);
    await settle();

    expect(core.sent).toEqual([]);
    backend.tabNavigated(TAB);
  });
});

describe("a yes after a stopped background process", () => {
  it("a yes after a stopped background process scans the waiting parts", async () => {
    const { area, tab, core, open } = await scannedThenStopped(1);
    tab.page.texts[0] = "Changed first.";
    tab.page.texts[1] = "Changed second.";
    const backend = open();

    const page = await done(backend.scanChangedParts());

    expect(core.sent).toEqual([["Changed first."], ["Changed second."]]);
    expect(wordsOf(page as ConceptScanResult)).toEqual(["Changed first.", "Changed second.", TEXTS[2]].sort());
    expect((await stored(area))?.sentWithoutAsking).toEqual([]);
    backend.tabNavigated(TAB);
  });

  it("a yes without a stored state answers the error", async () => {
    vi.useFakeTimers();
    const { core, open } = world();

    const reply = await done(open().scanChangedParts());

    expect(reply).toEqual({ error: "no scan to rescan" });
    expect(core.sent).toEqual([]);
  });

  it("a yes in exam mode restores nothing", async () => {
    const { area, tab, core, open } = await scannedThenStopped(0);
    tab.page.texts[0] = "Changed first.";
    area.data[EXAM_MODE_KEY] = { sessionId: "exam", startedAt: Date.now(), lastActivityAt: Date.now(), idleTimeoutSeconds: 3600 };
    const backend = open();

    const reply = await done(backend.scanChangedParts());

    expect(reply).toEqual(expect.objectContaining({ code: "exam_mode" }));
    expect(core.sent).toEqual([]);
    expect(tab.messages).toEqual([]);
  });
});
