import { MAX_WAIT_MS, POLL_MS, REQUEST_TIMEOUT_MS } from "./config";
import { CoreAuthError, CoreClient, type BearerSource } from "./coreClient";
import { OidcSession, type IdentityArea } from "./oidcAuth";
import { createExamModeBackend } from "./backgroundBackendExamMode";
import { createLibraryBackend } from "./backgroundBackendLibrary";
import { createPublishBackend } from "./backgroundBackendPublish";
import { createSignInBackend } from "./backgroundBackendSignIn";
import type { Backend } from "./backgroundBackendTypes";
import { ExamModeFlag } from "./examMode";
import type { ConceptScanResult } from "./conceptScan";
import type { HighlightResult } from "./highlight";
import { createConceptScanner, pageKeyOf } from "./backgroundRescan";
import { OfflineQueue } from "./offlineQueue";
import { createProgressBridge } from "./progressBridge";
import { runScan } from "./scanSession";
import type { ChromeLike, ReviewRow, ScanResponse } from "./messages";
import { TokenStore, type StorageArea } from "./tokenStore";
import type { Session } from "./types";

export type { Backend, ServerSignIn } from "./backgroundBackendTypes";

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

/**
 * Highlight results of a concept scan for the content script. The scan has no per-block topic
 * answer, so every block gets the scanned topic and is shown as new (`known: false`).
 */
function highlightsOf(result: ConceptScanResult): HighlightResult[] {
  const topic = { id: result.topicId, category: result.area, label: result.topic };
  return result.blocks.map((block) => ({ blockId: block.blockId, topic, known: false, concepts: block.concepts }));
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
  const requireSession = async (): Promise<Session> => {
    const session = await tokens.loadSession();
    if (!session) throw new CoreAuthError("not signed in");
    return session;
  };

  const examFlag = new ExamModeFlag(area, api.storage?.onChanged ?? { addListener() {} });
  const scanner = createConceptScanner({
    api,
    tokens,
    clientFor,
    pollMs: POLL_MS,
    maxWaitMs: MAX_WAIT_MS,
    blocked: () => examFlag.isOn(),
  });
  const examClient = async (): Promise<CoreClient> => clientFor(await requireSession());

  return {
    ...createExamModeBackend({ examClient, examFlag, stopRescan: () => scanner.stopRescan() }),
    ...createSignInBackend({
      api,
      tokens,
      oidc,
      clientAt,
      fetchImpl,
      area,
      examFlag,
      stopRescan: () => scanner.stopRescan(),
    }),
    ...createPublishBackend({ api, requireSession, clientFor }),
    ...createLibraryBackend({ requireSession, clientFor }),
    progress: createProgressBridge((session) => clientFor(session).courses, tokens),

    async scan() {
      const session = await requireSession();
      const [tab] = await api.tabs.query({ active: true, currentWindow: true });
      if (tab?.id === undefined) throw new Error("no active tab");
      const page = (await api.tabs.sendMessage(tab.id, { type: "scan" })) as ScanResponse;
      if (!page?.blocks) throw new Error("page gave no blocks");
      return runScan(clientFor(session), page.blocks, { pollMs: POLL_MS, maxWaitMs: MAX_WAIT_MS });
    },

    async scanConcepts(signal?: AbortSignal) {
      const session = await requireSession();
      // A new scan replaces the rescan of the page before it.
      scanner.stopRescan();
      const [tab] = await api.tabs.query({ active: true, currentWindow: true });
      if (tab?.id === undefined) throw new Error("no active tab");
      if (tab.url === undefined) throw new Error("page has no URL");
      const pageKey = pageKeyOf(tab.url);
      const result = await scanner.scanPage(session, tab.id, pageKey, signal);
      if (!("error" in result)) {
        scanner.startRescan(tab.id, pageKey, result);
        // The page shows the scan: its words get highlights and hover menus.
        api.tabs.sendMessage(tab.id, { type: "highlight", results: highlightsOf(result) }).catch(() => undefined);
      }
      return result;
    },

    async chooseConcept(topicId, word, conceptId) {
      const session = await requireSession();
      await clientFor(session).chooseConcept(topicId, word, conceptId);
    },

    async reassignConcept(topicId, word, fromConceptId, toConceptId) {
      const session = await requireSession();
      await clientFor(session).reassignConcept(topicId, word, fromConceptId, toConceptId);
    },

    async topicOverview(topicId) {
      const session = await requireSession();
      return clientFor(session).topicOverview(topicId);
    },

    pageMutated(tabId) {
      scanner.pageMutated(tabId);
    },

    tabNavigated(tabId) {
      scanner.tabNavigated(tabId);
    },

    async markKnown(topicId) {
      const session = await requireSession();
      return new OfflineQueue(area, clientFor(session)).markKnown(topicId);
    },

    async flush() {
      const session = await tokens.loadSession();
      if (!session) return null;
      return new OfflineQueue(area, clientFor(session)).flush();
    },

    async review() {
      const session = await requireSession();
      const client = clientFor(session);
      const marks = await client.listConceptMarks();
      if (marks.length === 0) return [];
      const checks = await client.lessonCheck(marks.map((mark) => mark.concept_id));
      const markById = new Map(marks.map((mark) => [mark.concept_id, mark]));
      const pageIds = new Set<number>();
      // The watched page (last scan merged with rescans) counts only while the active tab still shows it.
      // Limit: areas come from that scan only; off-page concepts fall in "Other concepts" because
      // the core review tree carries no concept ids per area.
      const [tab] = await api.tabs.query({ active: true, currentWindow: true });
      const watched = scanner.current();
      const scan = tab?.url !== undefined && watched?.pageKey === pageKeyOf(tab.url) ? watched.result : null;
      for (const block of scan?.blocks ?? []) {
        for (const item of block.concepts) if (item.conceptId !== null) pageIds.add(item.conceptId);
      }
      return checks.map((check): ReviewRow => {
        const mark = markById.get(check.concept_id);
        const onPage = pageIds.has(check.concept_id);
        // A stored mark wins; with no mark, an abstaining check leaves the state null.
        let state: ReviewRow["state"] = null;
        if (mark) state = mark.state;
        else if (check.state !== "abstain") state = check.state;
        return {
          conceptId: check.concept_id,
          label: mark?.label ?? check.label,
          state,
          evidence: mark?.evidence ?? check.evidence,
          area: onPage && scan ? scan.area : undefined,
          onPage,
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
