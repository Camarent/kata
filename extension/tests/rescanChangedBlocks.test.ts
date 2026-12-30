import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCoreClient } from "./helpers/coreMocks";
import { createConceptScanner } from "../src/backgroundRescan";
import type { ConceptScanResult, ScanChunkEvent } from "../src/conceptScan";
import { NOT_PICKED_SKIP_REASON, planChunks, UNSEEN_SKIP_REASON } from "../src/conceptScanPlan";
import { readPage } from "../src/pageRead";
import type { ChromeLike, ScanResponse } from "../src/messages";
import type { ScanStateEntry, ScanStateStore } from "../src/scanStateStore";
import { SETTINGS_KEYS } from "../src/settingsStore";
import type { StorageArea, TokenStore } from "../src/tokenStore";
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
 * An extract whose block text is `state.failText` fails. `events` collects the chunk events of the rescans.
 * `state.onRunning` runs on each `running` chunk event; `scanState` is the store the scanner persists to.
 */
function editablePage(initialTexts: readonly string[], scanState?: ScanStateStore, area?: StorageArea) {
  const page = { texts: [...initialTexts] };
  const state = { extractJobs: 0, failText: undefined as string | undefined, onRunning: undefined as (() => void) | undefined };
  const runningCancels = new Set<() => void>();
  const events: ScanChunkEvent[] = [];
  /** The `shown` result each rescan was started with: the marks on the page before it. */
  const shownOnRescan: ConceptScanResult[] = [];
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
    getPageMarks: () => Promise.resolve(null),
    scanExtract(input: { blocks: { id: number; text: string }[] }) {
      if (input.blocks.some((block) => block.text === state.failText)) {
        return Promise.reject(new Error("extract failed"));
      }
      state.extractJobs += 1;
      sent.set(
        state.extractJobs,
        input.blocks.map((block) => ({ id: block.id, text: block.text })),
      );
      return Promise.resolve(state.extractJobs);
    },
    jobStatus(id: number) {
      const blocks = sent.get(id) ?? [];
      return Promise.resolve({
        status: "done",
        topic: null,
        known: null,
        output: {
          areaId: 3,
          topicId: 7,
          blocks: blocks.map((block) => ({ blockId: block.id, concepts: [conceptOf(block.text)] })),
        },
      });
    },
  });
  const makeScanner = (store: ScanStateStore | undefined) =>
    createConceptScanner({
      api,
      tokens: {
        loadSession: () => Promise.resolve(SESSION),
      } as unknown as TokenStore,
      clientFor: () => client,
      pollMs: 0,
      maxWaitMs: 1000,
      runningCancels,
      scanState: store,
      area,
      reportRescan: (_tabId, shown) => {
        shownOnRescan.push(shown);
        return {
          onChunk: (event) => {
            events.push(event);
            if (event.state === "running") state.onRunning?.();
          },
          end: () => undefined,
        };
      },
    });
  const scanner = makeScanner(scanState);
  /** A scanner built anew over the same storage: what a restarted background process has. */
  const restartScanner = () => makeScanner(scanState);
  return { api, page, state, events, shownOnRescan, scanner, restartScanner, runningCancels };
}

type EditablePage = ReturnType<typeof editablePage>;

/** A scan state store in memory: one entry per page key, as the storage area keeps it. */
function memoryScanState(): ScanStateStore {
  const entries = new Map<string, ScanStateEntry>();
  return {
    read: (pageKey) => Promise.resolve(entries.get(pageKey) ?? null),
    write: (entry) => {
      entries.set(entry.pageKey, entry);
      return Promise.resolve();
    },
    clear: () => {
      entries.clear();
      return Promise.resolve();
    },
  };
}

/** The first scan of the editable page; the scan's result starts the rescan watch. */
async function scanFirst(pageUnderTest: EditablePage) {
  const read = await readPage(pageUnderTest.api, TAB);
  if (read.kind === "refused") throw new Error(read.refusal);
  const result = await pageUnderTest.scanner.scanBlocks(SESSION, TAB, PAGE_URL, read.page);
  if ("error" in result) throw new Error(result.error);
  pageUnderTest.scanner.startRescan(TAB, PAGE_URL, result);
  return result;
}

/** Fires one page change: the debounce timer runs out and the rescan starts. */
async function mutateAndDebounce(scanner: ReturnType<typeof createConceptScanner>): Promise<void> {
  scanner.pageMutated(TAB);
  await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
}

/** The words of the concepts in the watched result: one word per found concept. */
function watchedWords(scanner: ReturnType<typeof createConceptScanner>): string[] {
  return (scanner.current()?.result.blocks ?? []).flatMap((block) => block.concepts.map((concept) => concept.word));
}

describe("a rescan sends only the changed blocks", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("one changed block of twenty queues one extract job", async () => {
    const pageUnderTest = editablePage(paragraphs(20));
    await scanFirst(pageUnderTest);
    const jobsBefore = pageUnderTest.state.extractJobs;
    pageUnderTest.page.texts[5] = "A changed paragraph five.";

    await mutateAndDebounce(pageUnderTest.scanner);

    expect(pageUnderTest.state.extractJobs - jobsBefore).toBe(1);
  });

  it("a rescan keeps the remembered rejected blocks", () => {
    const blocks = [
      { id: "a", text: "Alpha" },
      { id: "b", text: "Beta" },
    ];
    // `a` is outside `only`: the rejected reason must win over the unchanged one.
    const plan = planChunks(blocks, { rejected: new Set(["a"]), unseen: new Set(), empty: new Set() }, new Set(["b"]));

    expect(plan.skipped).toContainEqual(expect.objectContaining({ index: 0, reason: NOT_PICKED_SKIP_REASON }));
    expect(plan.run.map((chunk) => chunk.index)).toEqual([1]);
  });

  it("a rescan keeps the remembered unseen blocks", () => {
    const blocks = [
      { id: "a", text: "Alpha" },
      { id: "b", text: "Beta" },
    ];
    // `a` is outside `only`: the unseen reason must win over the unchanged one.
    const plan = planChunks(blocks, { rejected: new Set(), unseen: new Set(["a"]), empty: new Set() }, new Set(["b"]));

    expect(plan.skipped).toContainEqual(expect.objectContaining({ index: 0, reason: UNSEEN_SKIP_REASON }));
    expect(plan.run.map((chunk) => chunk.index)).toEqual([1]);
  });

  it("moved blocks queue no job", async () => {
    const pageUnderTest = editablePage(["Alpha intro.", "Beta body.", "Gamma end."]);
    await scanFirst(pageUnderTest);
    const jobsBefore = pageUnderTest.state.extractJobs;
    pageUnderTest.page.texts = ["Beta body.", "Alpha intro.", "Gamma end."];

    await mutateAndDebounce(pageUnderTest.scanner);

    expect(pageUnderTest.state.extractJobs).toBe(jobsBefore);
  });

  it("a removed block queues no job and its concepts leave the result", async () => {
    const pageUnderTest = editablePage(["Alpha intro.", "Beta body."]);
    await scanFirst(pageUnderTest);
    const jobsBefore = pageUnderTest.state.extractJobs;
    pageUnderTest.page.texts = ["Alpha intro."];

    await mutateAndDebounce(pageUnderTest.scanner);

    expect(pageUnderTest.state.extractJobs).toBe(jobsBefore);
    expect(watchedWords(pageUnderTest.scanner)).toEqual(["Alpha intro."]);
  });

  it("unchanged parts keep their concepts and states", async () => {
    const pageUnderTest = editablePage(["Alpha intro.", "Beta body."]);
    await scanFirst(pageUnderTest);
    pageUnderTest.page.texts = ["New lead.", "Alpha intro.", "Beta body v2."];

    await mutateAndDebounce(pageUnderTest.scanner);

    const result = pageUnderTest.scanner.current()?.result;
    // Alpha moved from part 0 to part 1: its concept and its done state come along.
    expect(watchedWords(pageUnderTest.scanner)).toEqual(expect.arrayContaining(["Alpha intro.", "New lead.", "Beta body v2."]));
    expect(watchedWords(pageUnderTest.scanner)).not.toContain("Beta body.");
    expect(result?.chunks[1]).toEqual({ chunkId: 1, state: "done" });
  });

  it("a failed unchanged part can still be retried", async () => {
    const pageUnderTest = editablePage(["Alpha intro.", "Beta body."]);
    pageUnderTest.state.failText = "Beta body.";
    await scanFirst(pageUnderTest);
    pageUnderTest.page.texts = ["New lead.", "Alpha intro.", "Beta body."];

    await mutateAndDebounce(pageUnderTest.scanner);
    expect(pageUnderTest.scanner.current()?.result.chunks[2]?.state).toBe("failed");

    pageUnderTest.state.failText = undefined;
    const event = await pageUnderTest.scanner.retryChunk(SESSION, 2, () => () => undefined);

    expect(event).toMatchObject({ state: "done", chunkId: 2 });
    expect(pageUnderTest.scanner.current()?.result.chunks[2]?.state).toBe("done");
  });

  it("a failed changed block is sent again after a restart", async () => {
    const scanState = memoryScanState();
    // The site is on the auto-scan list: a restored page of another site waits for a yes.
    const listed: Record<string, unknown> = { [SETTINGS_KEYS.autoScanSites]: [new URL(PAGE_URL).origin] };
    const area = { get: (key: string) => Promise.resolve({ [key]: listed[key] }) } as unknown as StorageArea;
    const pageUnderTest = editablePage(["Alpha intro.", "Beta body."], scanState, area);
    await scanFirst(pageUnderTest);
    pageUnderTest.state.failText = "Beta body v2.";
    pageUnderTest.page.texts = ["Alpha intro.", "Beta body v2."];
    await mutateAndDebounce(pageUnderTest.scanner);
    expect(pageUnderTest.scanner.current()?.result.chunks[1]?.state).toBe("failed");
    pageUnderTest.state.failText = undefined;
    const jobsBefore = pageUnderTest.state.extractJobs;

    await pageUnderTest.restartScanner().restoreAndCheck(TAB, PAGE_URL);

    expect(pageUnderTest.state.extractJobs - jobsBefore).toBe(1);
  });

  it("a rescan stopped halfway keeps the stored states of its earlier parts", async () => {
    const scanState = memoryScanState();
    const pageUnderTest = editablePage(["Alpha intro.", "Beta body.", "Gamma end."], scanState);
    await scanFirst(pageUnderTest);
    pageUnderTest.page.texts = ["Alpha intro.", "Beta body v2.", "Gamma end."];
    // Stop as soon as the changed part runs: the send aborts before it lands.
    pageUnderTest.state.onRunning = () => {
      for (const cancel of pageUnderTest.runningCancels) cancel();
    };

    await mutateAndDebounce(pageUnderTest.scanner);

    const stored = await scanState.read(PAGE_URL);
    expect(stored?.parts.map((part) => part.state)).toEqual(["done", "done", "done"]);
  });

  it("a changed block within the limit shows new marks and keeps the old ones", async () => {
    const pageUnderTest = editablePage(["Alpha intro.", "Beta body."]);
    await scanFirst(pageUnderTest);
    pageUnderTest.page.texts = ["Alpha intro.", "Beta body v2."];

    await mutateAndDebounce(pageUnderTest.scanner);

    // The rescan reporter starts from the marks of the last scan: both old blocks, before the change.
    expect(pageUnderTest.shownOnRescan).toHaveLength(1);
    expect(pageUnderTest.shownOnRescan[0]?.blocks.map((block) => block.blockId)).toEqual([
      idOf("Alpha intro."),
      idOf("Beta body."),
    ]);
    expect(pageUnderTest.events).toContainEqual(expect.objectContaining({ chunkId: 1, state: "done" }));
    expect(watchedWords(pageUnderTest.scanner)).toEqual(expect.arrayContaining(["Alpha intro.", "Beta body v2."]));
  });

  it("the Scan button still scans the whole page", async () => {
    const pageUnderTest = editablePage(paragraphs(3));
    await scanFirst(pageUnderTest);
    const jobsBefore = pageUnderTest.state.extractJobs;
    const read = await readPage(pageUnderTest.api, TAB);
    if (read.kind === "refused") throw new Error(read.refusal);

    const result = await pageUnderTest.scanner.scanBlocks(SESSION, TAB, PAGE_URL, read.page);

    expect("error" in result).toBe(false);
    expect(pageUnderTest.state.extractJobs - jobsBefore).toBe(3);
  });
});
