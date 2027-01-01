import { MAX_WAIT_MS, POLL_MS, REQUEST_TIMEOUT_MS, SCAN_CANCELLED, SCAN_JOB_MAX_WAIT_MS } from "./config";
import { CoreAuthError, CoreClient, CoreHttpError, type BearerSource } from "./coreClient";
import { OidcSession, type IdentityArea } from "./oidcAuth";
import { createExamModeBackend } from "./backgroundBackendExamMode";
import { createLibraryBackend } from "./backgroundBackendLibrary";
import { createPathBackend } from "./backgroundBackendPath";
import { createPublishBackend } from "./backgroundBackendPublish";
import { createSignInBackend } from "./backgroundBackendSignIn";
import type { Backend, PagePick } from "./backgroundBackendTypes";
import { ExamModeFlag } from "./examMode";
import type { ChunkBlock, ChunkTarget, ConceptScanResult, ScanChunkEvent } from "./conceptScan";
import type { HighlightResult } from "./highlight";
import { createConceptScanner, pageKeyOf, refusalError } from "./backgroundRescan";
import { createScannedPageStore } from "./scannedPages";
import { createScanStateStore } from "./scanStateStore";
import { saveLastScanUse } from "./scanUsage";
import { readPage } from "./pageRead";
import { OfflineQueue, type FlushResult } from "./offlineQueue";
import { userTab } from "./panelFallback";
import { createProgressBridge } from "./progressBridge";
import { runScan } from "./scanSession";
import type { ChromeLike, ReviewRow, ReviewState, ScanPageInfo, ScanProgressMessage, ScanResponse } from "./messages";
import { DEFAULT_REVIEW_SORT, type PageMarks, type ReviewSortChoice, type ScanConceptItem } from "./coreClientTypes";
import { SettingsStore } from "./settingsStore";
import { TokenStore, type StorageArea } from "./tokenStore";
import { webOriginOf } from "./webOrigin";
import type { Session } from "./types";

export type { Backend, ServerSignIn, SummaryAnswer } from "./backgroundBackendTypes";

/** Identity stand-in for a browser without chrome.identity: every sign-in fails with a clear message. */
const NO_IDENTITY: IdentityArea = {
  getRedirectURL: () => "",
  launchWebAuthFlow: () => Promise.reject(new Error("chrome.identity is not available")),
};

/** Queues the modelhost job for each action that takes no payload. */
const MODELHOST_QUEUE: Record<"start" | "measure" | "status", (client: CoreClient) => Promise<number>> = {
  start: (client) => client.modelhost.modelhostUp(),
  measure: (client) => client.modelhost.modelhostMeasure(),
  status: (client) => client.modelhost.modelhostStatus(),
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const REVIEW_STATES: readonly ReviewState[] = ["known", "learning", "new"];

/** Narrows a state the core sent (typed as a plain string) to a review state; any other value throws. */
function asReviewState(value: string): ReviewState {
  const found = REVIEW_STATES.find((known) => known === value);
  if (found === undefined) throw new Error(`Unexpected concept state "${value}" from the core`);
  return found;
}

/** Longest page text the add-source screen takes from the active page; the rest is cut. */
const PAGE_PICK_MAX_CHARS = 200000;

/** The page text taken from the page's blocks, capped at `PAGE_PICK_MAX_CHARS`. */
function pageTextOf(blocks: ScanResponse["blocks"]): string {
  return blocks.map((block) => block.text).join("\n\n").slice(0, PAGE_PICK_MAX_CHARS);
}

/**
 * Whether a block counts as known: it has at least one concept and the user knows every one of them.
 * A block without concepts is not known. Both highlight paths use it, so the block colour agrees.
 */
function blockKnown(concepts: ReadonlyArray<{ state: ReviewState }>): boolean {
  return concepts.length > 0 && concepts.every((concept) => concept.state === "known");
}

/**
 * Highlight results of the blocks of one chunk for the content script. The scan has no per-block topic
 * answer, so every block gets the scanned topic; its `known` comes from the states of its concepts.
 */
function highlightsOf(target: ChunkTarget, blocks: ChunkBlock[]): HighlightResult[] {
  const topic = { id: target.topicId, category: target.area, label: target.topic };
  return blocks.map((block) => ({
    blockId: block.blockId,
    topic,
    known: blockKnown(block.concepts),
    concepts: block.concepts,
  }));
}

/**
 * Highlight results restored from a scanned page's stored marks. Only blocks whose content hash is still on
 * the page get a mark: a block whose text changed has a new hash and stays unmarked.
 */
function restoredHighlights(marks: PageMarks, pageBlockIds: ReadonlySet<string>): HighlightResult[] {
  const topic = { id: marks.topic_id, category: marks.area, label: marks.topic };
  return marks.blocks
    .filter((block) => pageBlockIds.has(block.block_hash) && block.concepts.length > 0)
    .map((block) => {
      const concepts = block.concepts.map(
        (concept): ScanConceptItem => ({
          word: concept.word,
          conceptId: concept.concept_id,
          label: concept.label,
          definition: concept.definition,
          state: asReviewState(concept.state),
          candidates: [],
          alsoKnownAs: concept.also_known_as.map((merge) => ({ mergeId: merge.merge_id, label: merge.label })),
        }),
      );
      return { blockId: block.block_hash, topic, known: blockKnown(concepts), concepts };
    });
}

/** The highlights a scan shows on its tab, by block id. */
export function shownHighlights(result: ConceptScanResult): Map<string, HighlightResult> {
  return new Map(highlightsOf(result, result.blocks).map((item): [string, HighlightResult] => [item.blockId, item]));
}

/** A scan run's chunk reporter, as `reportChunks` returns it. */
type ScanReporter = (event: ScanChunkEvent) => void;

/** The scan id of each reporter, by reporter. */
const scanIdOfReporter = new WeakMap<ScanReporter, string>();

/**
 * Cancels of the concept scans that run now, one per scan. Module state, because the stop message
 * arrives as a separate panel message while each scan message is still waiting for its reply.
 * Stop cancels every running scan by design: only one scan runs at a time per add-on.
 */
export const runningScanCancels = new Set<() => void>();

/** The tab of each scan run that reports now, by reporter; a run leaves the map when `endScanReport` ends it. */
const runningReporters = new Map<ScanReporter, number>();

/** How many scan runs have started on each tab. */
const scanStartsByTab = new Map<number, number>();

/**
 * Watches one tab for scan runs. The returned check answers true when a scan of the tab ran at the time of
 * this call, runs now, or started in between, even one that has ended since.
 */
function watchTabScans(tabId: number): () => boolean {
  const isScanning = (): boolean => [...runningReporters.values()].includes(tabId);
  const scanningAtStart = isScanning();
  const startsAtStart = scanStartsByTab.get(tabId);
  return () => scanningAtStart || isScanning() || scanStartsByTab.get(tabId) !== startsAtStart;
}

/** The scan ids of the runs that report now: Stop reads them so the panel knows which runs it stopped. */
export function currentScanIds(): ReadonlyArray<string> {
  return [...runningReporters.keys()].flatMap((report) => {
    const scanId = scanIdOfReporter.get(report);
    return scanId === undefined ? [] : [scanId];
  });
}

/** Ends a scan run: its id leaves `currentScanIds`. */
export function endScanReport(report: ScanReporter): void {
  runningReporters.delete(report);
}

/**
 * Reports a scan's chunk events: each goes to the extension pages as `scan:progress`, and a done chunk's
 * concepts are highlighted on the tab at once, not at the end of the scan. `shown` holds the highlights the
 * tab shows for the scan; every highlight message resends all of them, because the content script unwraps
 * the whole element of a block before it wraps the concepts of the message.
 */
export function reportChunks(
  api: ChromeLike,
  tabId: number,
  shown: Map<string, HighlightResult> = new Map(),
): ScanReporter {
  // One id per reporter: the scan run's events share it, so the panel tells a stopped scan's late events apart.
  const scanId = globalThis.crypto.randomUUID();
  const reporter: ScanReporter = (event) => {
    const progress: ScanProgressMessage = {
      type: "scan:progress",
      scanId,
      chunkId: event.chunkId,
      state: event.state,
      index: event.index,
      total: event.total,
      position: event.position,
      provider: event.provider,
      model: event.model,
      failedCode: event.code,
      failedDetail: event.detail,
      target: event.target,
      blocks: event.blocks,
    };
    // The pin lives in the content script, which hears only tab messages: the runtime copy reaches extension pages.
    api.runtime.sendMessage(progress).catch(() => undefined);
    api.tabs.sendMessage(tabId, progress).catch(() => undefined);
    if (event.state === "done" && event.target && event.blocks) {
      for (const item of highlightsOf(event.target, event.blocks)) shown.set(item.blockId, item);
      api.tabs.sendMessage(tabId, { type: "highlight", results: [...shown.values()] }).catch(() => undefined);
    }
  };
  scanIdOfReporter.set(reporter, scanId);
  runningReporters.set(reporter, tabId);
  scanStartsByTab.set(tabId, (scanStartsByTab.get(tabId) ?? 0) + 1);
  return reporter;
}

/** The token store, the OIDC session and the bearer source of the core client, over one storage area. */
export interface CoreAuth {
  tokens: TokenStore;
  oidc: OidcSession;
  auth: BearerSource;
}

/**
 * Builds the core auth over one storage area. Build it once per service worker and pass it to every
 * caller: one OidcSession then shares its refresh, so two callers never spend the same refresh token twice.
 */
export function createCoreAuth(api: ChromeLike, area: StorageArea, fetchImpl?: typeof fetch): CoreAuth {
  const tokens = new TokenStore(area);
  const oidc = new OidcSession({
    identity: api.identity ?? NO_IDENTITY,
    fetch: (input, init) => (fetchImpl ? fetchImpl(input, init) : fetch(input, init)),
    tokens,
    crypto: globalThis.crypto,
    now: () => Date.now(),
  });
  const auth = { accessToken: () => oidc.getAccessToken(), refresh: () => oidc.refreshNow() };
  return { tokens, oidc, auth };
}

/**
 * Builds the backend over the chrome tabs API and the extension storage area. Pass the core auth the
 * service worker shares with the relay; without it, the backend builds its own over the same area.
 */
export function createBackend(
  api: ChromeLike,
  area: StorageArea,
  fetchImpl?: typeof fetch,
  coreAuth: CoreAuth = createCoreAuth(api, area, fetchImpl),
): Backend {
  const { tokens, oidc, auth } = coreAuth;
  const clientAt = (baseUrl: string): CoreClient =>
    new CoreClient({ baseUrl, auth, timeoutMs: REQUEST_TIMEOUT_MS, fetchImpl });
  const clientFor = (session: Session): CoreClient => clientAt(session.baseUrl);
  /** The flush running now, if any; see `flush`. */
  let flushing: Promise<FlushResult | null> | undefined;
  const flushQueue = async (): Promise<FlushResult | null> => {
    const session = await tokens.loadSession();
    if (!session) return null;
    return new OfflineQueue(area, clientFor(session)).flush();
  };
  const requireSession = async (): Promise<Session> => {
    const session = await tokens.loadSession();
    if (!session) throw new CoreAuthError("not signed in");
    return session;
  };

  const examFlag = new ExamModeFlag(area, api.storage?.onChanged ?? { addListener() {} });
  const scannedPages = createScannedPageStore(area);
  const scanState = createScanStateStore(area);
  const scanner = createConceptScanner({
    api,
    tokens,
    clientFor,
    pollMs: POLL_MS,
    maxWaitMs: SCAN_JOB_MAX_WAIT_MS,
    blocked: () => examFlag.isOn(),
    loadBlocked: () => examFlag.load(),
    runningCancels: runningScanCancels,
    pages: scannedPages,
    area,
    scanState,
    reportRescan: (tabId, shown) => {
      const report = reportChunks(api, tabId, shownHighlights(shown));
      return { onChunk: report, end: () => endScanReport(report) };
    },
    onChangedPartsWaiting: ({ tabId, count }) => {
      api.tabs.sendMessage(tabId, { type: "rescan:waiting", count }).catch(() => undefined);
    },
    // The record is best effort: a failed write loses the last scan's use shown in the panel, never a scan.
    reportScanUse: (report) => {
      saveLastScanUse(area, report).catch(() => undefined);
    },
  });
  const examClient = async (): Promise<CoreClient> => clientFor(await requireSession());

  /** Scans one tab's page and starts its rescan when the scan succeeds; the Scan button and a page load both use it. `options.explicit` marks a scan the user started, which a near-empty page does not refuse. */
  const scanTabPage = async (session: Session, tabId: number, signal?: AbortSignal, options?: { explicit?: boolean }) => {
    const read = await readPage(api, tabId, options);
    if (read.kind === "refused") return refusalError(read.refusal);
    // Stop landed during the page read: no run reports yet, so the cancel reply names no id for it. Its reporter
    // would then open a Scanning strip the panel cannot tell from a new scan, so the aborted scan reports nothing.
    if (signal?.aborted === true) return { error: SCAN_CANCELLED, cancelled: true as const };
    const pageKey = pageKeyOf(read.page.url);
    const report = reportChunks(api, tabId);
    let result: Awaited<ReturnType<typeof scanner.scanBlocks>>;
    try {
      result = await scanner.scanBlocks(session, tabId, pageKey, read.page, signal, report, undefined, options?.explicit === true);
    } finally {
      endScanReport(report);
    }
    if (!("error" in result)) {
      // No concept in this scan: clear the marks an earlier scan left on the tab.
      if (result.blocks.length === 0) api.tabs.sendMessage(tabId, { type: "highlight", results: [] }).catch(() => undefined);
      scanner.startRescan(tabId, pageKey, result, options?.explicit === true);
    }
    return result;
  };

  return {
    ...createExamModeBackend({ examClient, examFlag, storage: area, stopRescan: () => scanner.stopRescan() }),
    ...createSignInBackend({
      api,
      tokens,
      oidc,
      clientAt,
      fetchImpl,
      area,
      examFlag,
      endScanSession: () => scanner.endSession(),
      scannedPages,
      scanState,
    }),
    ...createPublishBackend({ api, requireSession, clientFor }),
    ...createPathBackend({ requireSession, clientFor }),
    ...createLibraryBackend({ requireSession, clientFor }),
    progress: createProgressBridge((session) => clientFor(session).courses, tokens),

    async scan() {
      const session = await requireSession();
      const tab = await userTab(api);
      if (tab?.id === undefined) throw new Error("no active tab");
      const read = await readPage(api, tab.id);
      if (read.kind === "refused") throw new Error(`page cannot be scanned: ${read.refusal}`);
      return runScan(clientFor(session), read.page.blocks, { pollMs: POLL_MS, maxWaitMs: MAX_WAIT_MS });
    },

    async scanConcepts(signal?: AbortSignal) {
      const session = await requireSession();
      // A new scan replaces the rescan of the page before it.
      scanner.stopRescan();
      const tab = await userTab(api);
      if (tab?.id === undefined) throw new Error("no active tab");
      // The card's Scan button is an explicit user scan: a near-empty page is scanned, not refused.
      return scanTabPage(session, tab.id, signal, { explicit: true });
    },

    async scanChangedParts(signal?: AbortSignal) {
      const session = await requireSession();
      return scanner.scanChangedParts(session, signal);
    },

    async autoScanPage(tabId: number, url: string) {
      const origin = webOriginOf(url);
      if (origin === null || !(await new SettingsStore(area).autoScanSites()).includes(origin)) return undefined;
      const session = await tokens.loadSession();
      if (!session) return undefined;
      const pageKey = pageKeyOf(url);
      const watchedNow = scanner.current();
      // A page with stored state, or one already watched, gets no whole scan: it is restored when needed
      // and runs one check of the page. A first visit gets a first scan of every planned block as today.
      if ((await scanState.read(pageKey)) === null && watchedNow?.pageKey !== pageKey) {
        // No stopRescan here: a failed scan of this tab must leave the rescan of another watched tab running.
        // Registered so panel:scanCancel stops it too; the cancel leaves the set when the scan ends.
        const controller = new AbortController();
        const cancel = (): void => controller.abort();
        runningScanCancels.add(cancel);
        try {
          return await scanTabPage(session, tabId, controller.signal);
        } finally {
          runningScanCancels.delete(cancel);
        }
      }
      return scanner.restoreAndCheck(tabId, pageKey, true);
    },

    async addCurrentSite(origin: string) {
      // The origin comes from the panel's grant; only a web origin (not a chrome:// or file: page) is listed.
      if (webOriginOf(origin) !== origin) throw new Error("page has no usable URL");
      await new SettingsStore(area).addAutoScanSite(origin);
    },

    async pagePick(): Promise<PagePick> {
      const tab = await userTab(api);
      if (tab?.id === undefined) throw new Error("no active tab");
      const read = await readPage(api, tab.id);
      if (read.kind === "refused") return { refusal: read.refusal };
      const { page } = read;
      if (page.blocks.length === 0) throw new Error("page has no text blocks");
      const text = pageTextOf(page.blocks);
      // The query and fragment can carry tokens or personal data; the add-source screen needs only the page.
      const url = new URL(page.url);
      url.search = "";
      url.hash = "";
      return { url: url.toString(), text, secretBlocks: page.secretBlocks };
    },

    async scanPage(): Promise<ScanPageInfo> {
      const tab = await userTab(api);
      if (tab?.id === undefined) throw new Error("no active tab");
      const read = await readPage(api, tab.id, { explicit: true });
      if (read.kind === "refused") throw new Error(`page cannot be scanned: ${read.refusal}`);
      const { page } = read;
      if (page.blocks.length === 0) throw new Error("page has no text blocks");
      const text = pageTextOf(page.blocks);
      const { url, title, secretBlocks } = page;
      const pageKey = pageKeyOf(url);
      const parts = await scanner.partStatesOf(pageKey);
      return { pageKey, url, title, text, secretBlocks, ...(parts === undefined ? {} : { parts }) };
    },

    async retryScanChunk(chunkId, signal) {
      const session = await requireSession();
      let report: ScanReporter | undefined;
      try {
        return await scanner.retryChunk(
          session,
          chunkId,
          (watched) => {
            // The retry asks for a reporter again for its final event: the one before has ended.
            if (report !== undefined) endScanReport(report);
            report = reportChunks(api, watched.tabId, shownHighlights(watched.result));
            return report;
          },
          signal,
        );
      } finally {
        if (report !== undefined) endScanReport(report);
      }
    },

    async chooseConcept(topicId, word, conceptId) {
      const session = await requireSession();
      await clientFor(session).chooseConcept(topicId, word, conceptId);
    },

    async reassignConcept(topicId, word, fromConceptId, toConceptId) {
      const session = await requireSession();
      await clientFor(session).reassignConcept(topicId, word, fromConceptId, toConceptId);
    },

    async undoConceptMerge(mergeId) {
      const session = await requireSession();
      await clientFor(session).undoConceptMerge(mergeId);
    },

    async topicOverview(topicId) {
      const session = await requireSession();
      return clientFor(session).topicOverview(topicId);
    },

    async storedScan(url) {
      const pageKey = pageKeyOf(url);
      if (scanner.current()?.pageKey === pageKey) return true;
      const client = clientFor(await requireSession());
      if ((await client.getClassification(pageKey)) !== null) return true;
      // A page the core has no graph for (404) has no stored scan; any other failure reaches the panel as an error.
      return client.graphPage(pageKey).then(
        () => true,
        (err: unknown) => {
          if (err instanceof CoreHttpError && err.status === 404) return false;
          throw err;
        },
      );
    },

    async pageReady(tabId, url) {
      const scanOwnsTab = watchTabScans(tabId);
      // The browser hides the address of a site without a grant: a page at another address ends its rescan.
      scanner.tabNavigated(tabId, url);
      if (webOriginOf(url) === null) return;
      const session = await tokens.loadSession();
      if (!session) return;
      const pageKey = pageKeyOf(url);
      // After a restart nothing is watched: restore the stored scan of the active tab's page and run one
      // check of it. A page whose scan runs now is never restored: its stored state belongs to that scan.
      const active = await userTab(api);
      if (active?.id === tabId && scanner.current() === undefined && !scanOwnsTab()) {
        await scanner.restoreAndCheck(tabId, pageKey);
      }
      // A page the store does not know has no stored marks: no core request.
      if ((await scannedPages.read(pageKey)) === null) return;
      const marks = await clientFor(session).getPageMarks(pageKey);
      if (marks === null) return;
      const read = await readPage(api, tabId);
      if (read.kind === "refused") return;
      // A scan that started meanwhile owns the marks of its tab: the restore sends nothing over it.
      if (scanOwnsTab()) return;
      const pageBlockIds = new Set(read.page.blocks.map((block) => block.id));
      api.tabs.sendMessage(tabId, { type: "highlight", results: restoredHighlights(marks, pageBlockIds) }).catch(() => undefined);
    },

    pageMutated(tabId) {
      scanner.pageMutated(tabId);
    },

    tabNavigated(tabId, url) {
      scanner.tabNavigated(tabId, url);
    },

    async markKnown(topicId) {
      const session = await requireSession();
      return new OfflineQueue(area, clientFor(session)).markKnown(topicId);
    },

    // Single-flight: a call during a running flush gets that flush's result, so each queued mark is sent once.
    flush() {
      flushing ??= flushQueue().finally(() => {
        flushing = undefined;
      });
      return flushing;
    },

    async review(choice: ReviewSortChoice = DEFAULT_REVIEW_SORT) {
      const session = await requireSession();
      const client = clientFor(session);
      const marks = await client.listConceptMarks();
      const markById = new Map(marks.map((mark) => [mark.concept_id, mark]));
      // The core lists the caller's concepts in the chosen sort and order, without ignored ones.
      const concepts = await client.reviewConcepts({ sort: choice.sort, order: choice.order });
      const pageIds = new Set<number>();
      // The watched page (last scan merged with rescans) counts only while the active tab still shows it.
      // Limit: areas come from that scan only; off-page concepts fall in "Other concepts" because
      // the core review tree carries no concept ids per area.
      const tab = await userTab(api);
      const watched = scanner.current();
      // A tab whose address is hidden counts as the watched page when it is the watched tab.
      const onWatchedPage = tab?.url !== undefined ? watched?.pageKey === pageKeyOf(tab.url) : watched?.tabId === tab?.id;
      const scan = onWatchedPage ? watched?.result : null;
      for (const block of scan?.blocks ?? []) {
        for (const item of block.concepts) if (item.conceptId !== null) pageIds.add(item.conceptId);
      }
      return concepts.map((concept): ReviewRow => {
        const mark = markById.get(concept.concept_id);
        const onPage = pageIds.has(concept.concept_id);
        return {
          conceptId: concept.concept_id,
          label: mark?.label ?? concept.label,
          // An unmarked concept has no review state yet.
          state: mark ? asReviewState(mark.state) : null,
          evidence: mark?.evidence ?? "",
          area: onPage && scan ? scan.area : undefined,
          onPage
        };
      });
    },

    async setConcept(conceptId, state) {
      const session = await requireSession();
      await new OfflineQueue(area, clientFor(session)).markConcept(conceptId, state);
    },

    async pendingCount() {
      const session = await tokens.loadSession();
      if (!session) return 0;
      return new OfflineQueue(area, clientFor(session)).count();
    },

    async modelhost(request) {
      const session = await requireSession();
      const client = clientFor(session);
      const id =
        request.action === "use"
          ? await client.modelhost.modelhostUse(request.engine)
          : await MODELHOST_QUEUE[request.action](client);
      const deadline = Date.now() + MAX_WAIT_MS;
      for (;;) {
        const result = await client.modelhost.modelhostResult(id);
        if (result !== "pending" || Date.now() >= deadline) return result;
        await sleep(POLL_MS);
      }
    },
  };
}
