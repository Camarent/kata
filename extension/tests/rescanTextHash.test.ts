import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeCoreClient } from "./helpers/coreMocks";
import { createConceptScanner } from "../src/backgroundRescan";
import { registerContentScript, type ContentMessage, type RuntimeLike } from "../src/content";
import { readPage } from "../src/pageRead";
import { scanBlocks } from "../src/scanner";
import type { ChromeLike, ScanResponse } from "../src/messages";
import type { TokenStore } from "../src/tokenStore";
import type { Session } from "../src/types";

const TAB = 7;
const PAGE_URL = "https://ex.test/lesson";
const SESSION = {} as Session;
/** The rescan debounce after a page change, in milliseconds (the value the scanner uses). */
const RESCAN_DEBOUNCE_MS = 1500;
/** Attribute kata puts on its own elements (scanner.ts OWN_ELEMENT_ATTR); written out so a rename fails this test. */
const OWN_ATTR = "data-kata-own";
const CLASSIFICATION = {
  area_id: 3,
  topic_id: 7,
  area: "Networking",
  topic: "Transport",
  candidates: [],
};
const FIRST_TEXT = "The TCP handshake has three steps.";
const SECOND_TEXT = "Call 555-0100 for the lab desk.";

/**
 * A tab whose page blocks the test edits by hand, with a core client that counts the extract jobs it is sent.
 * `scanCalls` counts the page reads; `extractJobs` counts the core job calls the rescan made.
 */
function editablePage(initialTexts: readonly string[]) {
  const page = { texts: [...initialTexts] };
  const state = { scanCalls: 0, extractJobs: 0 };
  const inputs = new Map<number, { id: number; text: string }[]>();
  const api = {
    tabs: {
      sendMessage(_tabId: number, message: { type: string }) {
        if (message.type !== "scan") return Promise.resolve(undefined);
        state.scanCalls += 1;
        // A block id is the hash of its text on the page: a changed text is a new block.
        const blocks = page.texts.map((text) => ({ id: `id:${text}`, text }));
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
      const jobId = state.extractJobs;
      inputs.set(
        jobId,
        input.blocks.map((block) => ({ id: block.id, text: block.text })),
      );
      return Promise.resolve(jobId);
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
  });
  return { api, page, state, scanner };
}

/** The first scan of the editable page: read through pageRead, then scanned block by block. */
async function scanFirst(pageUnderTest: ReturnType<typeof editablePage>) {
  const read = await readPage(pageUnderTest.api, TAB);
  if (read.kind === "refused") throw new Error(read.refusal);
  return pageUnderTest.scanner.scanBlocks(SESSION, TAB, PAGE_URL, read.page)
}

/** Fires one page change: the debounce timer runs out and the rescan starts. */
async function mutateAndDebounce(scanner: ReturnType<typeof createConceptScanner>): Promise<void> {
  scanner.pageMutated(TAB);
  await vi.advanceTimersByTimeAsync(RESCAN_DEBOUNCE_MS);
}

describe("the background rescan queues no job for a page with the same block texts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("a page mutation with the same block texts gives no new core job call", async () => {
    const pageUnderTest = editablePage([FIRST_TEXT]);
    const first = await scanFirst(pageUnderTest);
    if ("error" in first) throw new Error(first.error);
    pageUnderTest.scanner.startRescan(TAB, PAGE_URL, first);
    const jobsBefore = pageUnderTest.state.extractJobs;
    const readsBefore = pageUnderTest.state.scanCalls;

    await mutateAndDebounce(pageUnderTest.scanner);

    expect(pageUnderTest.state.scanCalls).toBe(readsBefore + 1);
    expect(pageUnderTest.state.extractJobs).toBe(jobsBefore);
  });

  it("a changed block text gives one rescan with one core job", async () => {
    const pageUnderTest = editablePage([FIRST_TEXT]);
    const first = await scanFirst(pageUnderTest);
    if ("error" in first) throw new Error(first.error);
    pageUnderTest.scanner.startRescan(TAB, PAGE_URL, first);
    const jobsBefore = pageUnderTest.state.extractJobs;
    pageUnderTest.page.texts = [SECOND_TEXT];

    await mutateAndDebounce(pageUnderTest.scanner);

    expect(pageUnderTest.state.extractJobs).toBe(jobsBefore + 1);
    expect(
      (pageUnderTest.scanner.current()?.result.blocks ?? []).map((block) => block.blockId),
    ).toEqual([expect.any(String)]);
  });

  it("the same texts again after a changed rescan still gives no core job call", async () => {
    const pageUnderTest = editablePage([FIRST_TEXT]);
    const first = await scanFirst(pageUnderTest);
    if ("error" in first) throw new Error(first.error);
    pageUnderTest.scanner.startRescan(TAB, PAGE_URL, first);
    pageUnderTest.page.texts = [SECOND_TEXT];
    await mutateAndDebounce(pageUnderTest.scanner);
    const jobsAfterChange = pageUnderTest.state.extractJobs;

    await mutateAndDebounce(pageUnderTest.scanner);

    expect(pageUnderTest.state.extractJobs).toBe(jobsAfterChange);
  });
});

describe("kata's own elements are not page text and not page changes", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("an own element with text leaves scanBlocks output unchanged", () => {
    document.body.innerHTML = `<p>${FIRST_TEXT}</p>`;
    const before = scanBlocks(document).map((block) => block.text);

    const own = document.createElement("div");
    own.setAttribute(OWN_ATTR, "");
    own.innerHTML = `<p>${SECOND_TEXT}</p>`;
    document.body.appendChild(own);

    expect(scanBlocks(document).map((block) => block.text)).toEqual(before);
  });

  describe("watch", () => {
    let runtime: { sent: unknown[]; send(message: ContentMessage): void } | undefined;

    afterEach(() => {
      runtime?.send({ type: "unwatch" });
      runtime = undefined;
    });

    it("an own element appended to the body sends no page:mutated", async () => {
      document.body.innerHTML = "<p>page</p>";
      runtime = registerWithRuntime();
      runtime.send({ type: "watch" });
      await flushObservers();
      runtime.sent.length = 0;

      const own = document.createElement("div");
      own.setAttribute(OWN_ATTR, "");
      own.textContent = SECOND_TEXT;
      document.body.appendChild(own);
      await flushObservers();

      expect(runtime.sent).toEqual([]);
    });

    it("a change inside an own element sends no page:mutated", async () => {
      document.body.innerHTML = `<p>page</p><div ${OWN_ATTR}=""><span>old</span></div>`;
      runtime = registerWithRuntime();
      runtime.send({ type: "watch" });
      await flushObservers();
      runtime.sent.length = 0;

      const span = document.querySelector("span");
      if (!span) throw new Error("no own span");
      span.textContent = "new";
      await flushObservers();

      expect(runtime.sent).toEqual([]);
    });
  });
});

/** Lets the page observers deliver their queued mutation records. */
async function flushObservers(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** Registers the content script with a fake runtime; `sent` collects the messages the watch posts. */
function registerWithRuntime(): { sent: unknown[]; send(message: ContentMessage): void } {
  let listener: ((m: unknown, s: unknown, r: (x: unknown) => void) => boolean | void) | undefined;
  const sent: unknown[] = [];
  const runtime: RuntimeLike = {
    onMessage: {
      addListener(l) {
        listener = l;
      },
    },
    sendMessage: async (message) => {
      sent.push(message);
      return undefined;
    },
  };
  registerContentScript(runtime, document);
  return {
    sent,
    send: (message) => {
      listener?.(message, {}, () => undefined);
    },
  };
}
