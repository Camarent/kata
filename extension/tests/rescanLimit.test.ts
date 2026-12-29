import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCoreClient } from "./helpers/coreMocks";
import { SCAN_CHUNK_CAP } from "../src/config";
import { createBackend } from "../src/backgroundBackend";
import { handlePanelMessage } from "../src/backgroundPanel";
import { createConceptScanner } from "../src/backgroundRescan";
import type { ConceptScanResult } from "../src/conceptScan";
import { readPage } from "../src/pageRead";
import { SETTINGS_KEYS, SettingsStore } from "../src/settingsStore";
import type { ChromeLike, ScanResponse } from "../src/messages";
import type { StorageArea, TokenStore } from "../src/tokenStore";
import type { Session } from "../src/types";
import { requestScan, type RequestRuntime } from "../src/cardRequests";

const TAB = 7;
const PAGE_URL = "https://ex.test/lesson";
const SESSION = {} as Session;
/** The rescan debounce after a page change, in milliseconds (the value the scanner uses). */
const RESCAN_DEBOUNCE_MS = 1500;
const CLASSIFICATION = { area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] };

/** An in-memory storage area holding the given items. */
function memoryArea(items: Record<string, unknown> = {}): StorageArea {
  const data = { ...items };
  return {
    get: (key: string) => Promise.resolve({ [key]: data[key] }),
    set: (update: Record<string, unknown>) => {
      Object.assign(data, update);
      return Promise.resolve();
    },
  } as unknown as StorageArea;
}

/** A block id is the hash of its text on the page: a changed text is a new block. */
const idOf = (text: string): string => `id:${text}`;

/** The concept an extract finds in a block: its word is the block text. */
function conceptOf(text: string) {
  return { word: text, conceptId: 1, label: text, definition: "", state: "known", candidates: [] };
}

function paragraphs(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `Paragraph ${index} about the lesson.`);
}

/**
 * A tab whose page blocks the test edits by hand, with a core client that counts the extract jobs it is sent.
 * `examOn` turns the exam mode gate on and off; `area` holds the stored limit.
 */
function editablePage(initialTexts: readonly string[], options: { area?: StorageArea; examOn?: { value: boolean } } = {}) {
  const page = { texts: [...initialTexts] };
  // A held job status keeps one send open.
  const state: { extractJobs: number; hold?: Promise<void> } = { extractJobs: 0 };
  const waiting: { tabId: number; pageKey: string; count: number }[] = [];
  const sent = new Map<number, { id: number; text: string }[]>();
  const api = {
    tabs: {
      query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
      sendMessage(_tabId: number, message: { type: string }) {
        if (message.type !== "scan") return Promise.resolve(undefined);
        const blocks = page.texts.map((text) => ({ id: idOf(text), text }));
        return Promise.resolve({ url: PAGE_URL, blocks } as ScanResponse);
      },
    },
    runtime: {
      sendMessage: () => Promise.resolve(undefined),
    },
  } as unknown as ChromeLike;
  const client = fakeCoreClient({
    getClassification: () => Promise.resolve(CLASSIFICATION),
    scanExtract(input: { blocks: { id: number; text: string }[] }) {
      state.extractJobs += 1;
      sent.set(
        state.extractJobs,
        input.blocks.map((block) => ({ id: block.id, text: block.text })),
      );
      return Promise.resolve(state.extractJobs);
    },
    async jobStatus(id: number) {
      await state.hold;
      const blocks = sent.get(id) ?? [];
      return {
        status: "done",
        topic: null,
        known: null,
        output: {
          areaId: 3,
          topicId: 7,
          blocks: blocks.map((block) => ({ blockId: block.id, concepts: [conceptOf(block.text)] })),
        },
      };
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
    blocked: () => options.examOn?.value === true,
    area: options.area,
    onChangedPartsWaiting: (report) => {
      waiting.push(report);
    },
  });
  return { api, page, state, waiting, scanner };
}

type EditablePage = ReturnType<typeof editablePage>;

/** Scans the page as it is now and starts the watch on the result; `explicit` marks a scan the person started. */
async function scanPage(pageUnderTest: EditablePage, explicit: boolean): Promise<void> {
  const read = await readPage(pageUnderTest.api, TAB);
  if (read.kind === "refused") throw new Error(read.refusal);
  const result = await pageUnderTest.scanner.scanBlocks(SESSION, TAB, PAGE_URL, read.page);
  if ("error" in result) throw new Error(result.error);
  pageUnderTest.scanner.startRescan(TAB, PAGE_URL, result, explicit);
}

/** Fires one page change: the debounce timer runs out and the rescan starts. */
async function mutateAndDebounce(pageUnderTest: EditablePage): Promise<void> {
  pageUnderTest.scanner.pageMutated(TAB);
  await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
}

/** Changes paragraph `index` of the page to a text that carries `label`. */
function changeParagraph(pageUnderTest: EditablePage, index: number, label: string): void {
  pageUnderTest.page.texts[index] = `Changed ${label} at ${index}.`;
}

/** The words of the concepts in the watched result: one word per found concept. */
function watchedWords(pageUnderTest: EditablePage): string[] {
  return (pageUnderTest.scanner.current()?.result.blocks ?? []).flatMap((block) => block.concepts.map((concept) => concept.word));
}

/** The result of the approval, asserted to be a page and not an error. */
function pageOf(result: ConceptScanResult | { error: string; code?: string }): ConceptScanResult {
  if ("error" in result) throw new Error(result.error);
  return result;
}

describe("the changed-parts limit", () => {
  it("the limit defaults to five and rejects bad values", async () => {
    const store = new SettingsStore(memoryArea());
    expect(await store.rescanAutoParts()).toBe(5);

    for (const bad of [1.5, -1, SCAN_CHUNK_CAP + 1, "3", null]) {
      const badStore = new SettingsStore(memoryArea({ [SETTINGS_KEYS.rescanAutoParts]: bad }));
      expect(await badStore.rescanAutoParts()).toBe(5);
    }

    await store.setRescanAutoParts(0);
    expect(await store.rescanAutoParts()).toBe(0);
    await store.setRescanAutoParts(SCAN_CHUNK_CAP);
    expect(await store.rescanAutoParts()).toBe(SCAN_CHUNK_CAP);
    await expect(store.setRescanAutoParts(SCAN_CHUNK_CAP + 1)).rejects.toThrow();
    await expect(store.setRescanAutoParts(2.5)).rejects.toThrow();
  });
});

describe("a rescan asks before it sends more changed parts than the limit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("five single changes are sent and the sixth waits", async () => {
    const pageUnderTest = editablePage(paragraphs(20));
    await scanPage(pageUnderTest, true);
    const jobsBefore = pageUnderTest.state.extractJobs;
    for (let index = 0; index < 5; index += 1) {
      changeParagraph(pageUnderTest, index, "single");
      await mutateAndDebounce(pageUnderTest);
    }
    expect(pageUnderTest.state.extractJobs - jobsBefore).toBe(5);

    changeParagraph(pageUnderTest, 5, "sixth");
    await mutateAndDebounce(pageUnderTest);

    expect(pageUnderTest.state.extractJobs - jobsBefore).toBe(5);
    expect(pageUnderTest.waiting.at(-1)).toEqual({ tabId: TAB, pageKey: PAGE_URL, count: 1 });
  });

  it("a change of six parts sends nothing", async () => {
    const pageUnderTest = editablePage(paragraphs(20));
    await scanPage(pageUnderTest, true);
    const jobsBefore = pageUnderTest.state.extractJobs;
    for (let index = 0; index < 6; index += 1) changeParagraph(pageUnderTest, index, "bulk");

    await mutateAndDebounce(pageUnderTest);

    expect(pageUnderTest.state.extractJobs).toBe(jobsBefore);
    expect(pageUnderTest.waiting.at(-1)?.count).toBe(6);
  });

  it("a scan the person starts resets the count", async () => {
    const pageUnderTest = editablePage(paragraphs(20));
    await scanPage(pageUnderTest, true);
    for (let index = 0; index < 5; index += 1) {
      changeParagraph(pageUnderTest, index, "single");
      await mutateAndDebounce(pageUnderTest);
    }
    // The count of five sent parts is spent; a new scan the person starts gives the count back.
    await scanPage(pageUnderTest, true);
    const jobsBefore = pageUnderTest.state.extractJobs;

    changeParagraph(pageUnderTest, 7, "after start");
    await mutateAndDebounce(pageUnderTest);

    expect(pageUnderTest.state.extractJobs - jobsBefore).toBe(1);
  });

  it("the waiting count follows the page", async () => {
    const pageUnderTest = editablePage(paragraphs(20));
    await scanPage(pageUnderTest, true);
    for (let index = 0; index < 5; index += 1) {
      changeParagraph(pageUnderTest, index, "single");
      await mutateAndDebounce(pageUnderTest);
    }
    changeParagraph(pageUnderTest, 5, "waits");
    await mutateAndDebounce(pageUnderTest);
    changeParagraph(pageUnderTest, 6, "waits");
    await mutateAndDebounce(pageUnderTest);
    // The page goes back to the texts of the last sent scan: no change waits any more.
    pageUnderTest.page.texts[5] = paragraphs(20)[5] ?? "";
    pageUnderTest.page.texts[6] = paragraphs(20)[6] ?? "";
    await mutateAndDebounce(pageUnderTest);

    expect(pageUnderTest.waiting.map((report) => report.count)).toEqual([1, 2, 0]);
  });

  it("an approved scan sends all waiting parts and resets the count", async () => {
    const pageUnderTest = editablePage(paragraphs(20));
    await scanPage(pageUnderTest, true);
    for (let index = 0; index < 6; index += 1) changeParagraph(pageUnderTest, index, "approve");
    await mutateAndDebounce(pageUnderTest);

    pageOf(await pageUnderTest.scanner.scanChangedParts(SESSION));

    expect(watchedWords(pageUnderTest)).toContain("Changed approve at 5.");
    expect(pageUnderTest.waiting.at(-1)?.count).toBe(0);
    changeParagraph(pageUnderTest, 7, "after approval");
    await mutateAndDebounce(pageUnderTest);
    expect(pageUnderTest.waiting.at(-1)?.count).toBe(0);
  });

  it("exam mode sends nothing", async () => {
    const examOn = { value: false };
    const pageUnderTest = editablePage(paragraphs(20), { examOn });
    await scanPage(pageUnderTest, true);
    for (let index = 0; index < 6; index += 1) changeParagraph(pageUnderTest, index, "exam");
    await mutateAndDebounce(pageUnderTest);
    const jobsBefore = pageUnderTest.state.extractJobs;
    examOn.value = true;

    const result = await pageUnderTest.scanner.scanChangedParts(SESSION);

    expect(result).toEqual(expect.objectContaining({ code: "exam_mode" }));
    expect(pageUnderTest.state.extractJobs).toBe(jobsBefore);
  });

  it("an approval during an automatic send does not send the same parts again", async () => {
    const pageUnderTest = editablePage(paragraphs(20));
    await scanPage(pageUnderTest, true);
    const jobsBefore = pageUnderTest.state.extractJobs;
    let release: () => void = () => undefined;
    pageUnderTest.state.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    changeParagraph(pageUnderTest, 0, "in flight");
    await mutateAndDebounce(pageUnderTest);

    const approval = pageUnderTest.scanner.scanChangedParts(SESSION);
    await vi.advanceTimersByTimeAsync(0);
    release();
    await vi.advanceTimersByTimeAsync(0);
    pageOf(await approval);

    expect(pageUnderTest.state.extractJobs - jobsBefore).toBe(1);
  });

  it("a failed approval keeps the count, so the next change still waits", async () => {
    const pageUnderTest = editablePage(paragraphs(20));
    await scanPage(pageUnderTest, true);
    for (let index = 0; index < 5; index += 1) {
      changeParagraph(pageUnderTest, index, "counted");
      await mutateAndDebounce(pageUnderTest);
    }
    changeParagraph(pageUnderTest, 5, "left waiting");
    await mutateAndDebounce(pageUnderTest);
    let release: () => void = () => undefined;
    pageUnderTest.state.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const jobsBefore = pageUnderTest.state.extractJobs;
    // Stop during the approval makes the send fail: the parts stay unsent.
    const stop = new AbortController();
    const approval = pageUnderTest.scanner.scanChangedParts(SESSION, stop.signal);
    await vi.advanceTimersByTimeAsync(0);
    stop.abort();
    release();
    await vi.advanceTimersByTimeAsync(0);
    const failed = await approval;
    expect(failed).toEqual(expect.objectContaining({ error: expect.any(String) }));
    expect(pageUnderTest.waiting.at(-1)?.count).toBe(1);
    const jobsAfterFailure = pageUnderTest.state.extractJobs;

    changeParagraph(pageUnderTest, 7, "after failure");
    await mutateAndDebounce(pageUnderTest);

    expect(pageUnderTest.state.extractJobs).toBe(jobsAfterFailure);
    expect(pageUnderTest.waiting.at(-1)?.count).toBe(2);
  });

  it("limit zero always asks", async () => {
    const pageUnderTest = editablePage(paragraphs(20), { area: memoryArea({ [SETTINGS_KEYS.rescanAutoParts]: 0 }) });
    await scanPage(pageUnderTest, true);
    const jobsBefore = pageUnderTest.state.extractJobs;
    changeParagraph(pageUnderTest, 0, "zero");

    await mutateAndDebounce(pageUnderTest);

    expect(pageUnderTest.state.extractJobs).toBe(jobsBefore);
    expect(pageUnderTest.waiting.at(-1)?.count).toBe(1);
  });
});

describe("the card asks for the changed parts", () => {
  it("the card can ask for the changed parts", async () => {
    const sent: unknown[] = [];
    const runtime: RequestRuntime = {
      sendMessage(message: unknown) {
        sent.push(message);
        return Promise.resolve({ ok: false, error: "not a scan" });
      },
    };

    await requestScan(runtime, "panel:scanChangedParts");
    await requestScan(runtime);

    expect(sent).toEqual([{ type: "panel:scanChangedParts" }, { type: "panel:scanConcepts" }]);
  });
});

/** The fake core of the backend tests: every extract job answers one concept per sent block. */
function fakeCore() {
  const sent: string[][] = [];
  const state: { hold?: Promise<void> } = {};
  const outputs = new Map<number, unknown>();
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST" && url.endsWith("/jobs")) {
      const body = JSON.parse(String(init.body)) as { payload: string };
      const { blocks } = JSON.parse(body.payload) as { blocks: { id: number; text: string }[] };
      sent.push(blocks.map((block) => block.text));
      outputs.set(sent.length, {
        area_id: 3,
        topic_id: 7,
        blocks: blocks.map((block) => ({ blockId: block.id, concepts: [conceptOf(block.text)] })),
      });
      return json({ id: sent.length });
    }
    const status = /\/jobs\/(\d+)$/.exec(url);
    if (status) {
      await state.hold;
      return json({ status: "done", topic: null, known: null, output: outputs.get(Number(status[1])) });
    }
    if (url.includes("/scan/classification")) return json(CLASSIFICATION);
    return json({ detail: "not in fake" }, 404);
  });
  return { sent, state, fetchImpl: fetchImpl as unknown as typeof fetch };
}

/** A signed-in backend that has scanned a page of three paragraphs, with the given stored limit. */
async function scannedBackend(limit: number) {
  const page = { texts: paragraphs(3) };
  const tabMessages: { type: string; count?: number }[] = [];
  const api = {
    tabs: {
      query: () => Promise.resolve([{ id: TAB, url: PAGE_URL }]),
      sendMessage(_tabId: number, message: { type: string; count?: number }) {
        tabMessages.push(message);
        if (message.type !== "scan") return Promise.resolve(undefined);
        const blocks = page.texts.map((text) => ({ id: idOf(text), text }));
        return Promise.resolve({ url: PAGE_URL, blocks } as ScanResponse);
      },
    },
    runtime: { sendMessage: () => Promise.resolve(undefined) },
  } as unknown as ChromeLike;
  const area = memoryArea({
    "kata.session": { baseUrl: "https://core.test", token: "tok" },
    [SETTINGS_KEYS.rescanAutoParts]: limit,
  });
  const core = fakeCore();
  const backend = createBackend(api, area, core.fetchImpl);
  const first = backend.scanConcepts();
  await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
  await first;
  /** Changes one paragraph and fires the page change the content script reports. */
  const change = async (index: number): Promise<void> => {
    page.texts[index] = `Changed text at ${index}.`;
    backend.pageMutated(TAB);
    await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
  };
  const waitingCounts = (): (number | undefined)[] =>
    tabMessages.filter((message) => message.type === "rescan:waiting").map((message) => message.count);
  return { backend, core, change, waitingCounts };
}

describe("the backend drives the changed-parts limit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a stored limit other than five changes what the backend scanner sends", async () => {
    const { backend, core, change } = await scannedBackend(1);
    const jobsBefore = core.sent.length;

    await change(0);
    await change(1);

    expect(core.sent.length - jobsBefore).toBe(1);
    backend.tabNavigated(TAB);
  });

  it("the tab hears the waiting count", async () => {
    const { backend, change, waitingCounts } = await scannedBackend(0);

    await change(0);

    expect(waitingCounts()).toEqual([1]);
    backend.tabNavigated(TAB);
  });

  it("the panel request sends only the waiting parts and answers the merged page", async () => {
    const { backend, core, change } = await scannedBackend(0);
    await change(1);
    const jobsBefore = core.sent.length;

    const request = handlePanelMessage(backend, { type: "panel:scanChangedParts" });
    await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
    const reply = await request;

    expect(core.sent.slice(jobsBefore)).toEqual([["Changed text at 1."]]);
    const page = (reply as { data: ConceptScanResult }).data;
    const words = page.blocks.flatMap((block) => block.concepts.map((concept) => concept.word));
    expect(words.sort()).toEqual(["Changed text at 1.", paragraphs(3)[0], paragraphs(3)[2]].sort());
    backend.tabNavigated(TAB);
  });

  it("Stop cancels a scan of changed parts", async () => {
    const { backend, core, change } = await scannedBackend(0);
    await change(1);
    let release: () => void = () => undefined;
    core.state.hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    const request = handlePanelMessage(backend, { type: "panel:scanChangedParts" });
    await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
    await handlePanelMessage(backend, { type: "panel:scanCancel" });

    expect(await request).toEqual(expect.objectContaining({ cancelled: true }));
    release();
    await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
    backend.tabNavigated(TAB);
  });
});
