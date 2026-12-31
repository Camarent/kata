import type { PanelHandlers } from "./types";
import { button, el } from "./ui/dom";
import type { FailureAction } from "./ui/failureMessages";
import { SCAN_STATUS_COPY, TEXT_SCAN_RESULTS } from "./ui/strings";
import { ENGINE_MISSING_TEXT, SCAN_STATE_STRINGS, scanUsageText } from "./ui/scanStateStrings";
import { userMessage } from "./ui/userMessage";
import { errorBanner, renderScanStrip } from "./ui/panel/scanStrip";
import { scanFailureCopy, statusText, type ErrorReason } from "./ui/panel/statusText";
import type { PanelState, PanelStatus, ScanFailure } from "./sidepanelState";
import { SCAN_EXTRACT_WINDOW } from "./conceptScan";
import type { GraphPageOut, GraphTopicOut } from "./coreClient";
import { renderGraphView, type GraphViewData } from "./ui/panel/graphView";
import { renderReviewQuiz } from "./sidepanelReviewView";
import { examLocked } from "./sidepanelExamMode";
import { CLOUD_LEVELS } from "./cloudSetups";
import { answeredByText } from "./ui/answeredByStrings";
import { MatchSection } from "./ui/panel/matchQuestion";
import { mountPreact } from "./ui/jsx/mount";
import { keptElement, syncChildren } from "./ui/jsx/keptHosts";
import { renderSortControl, type SortKey, type SortOrder } from "./ui/sortControl";
import type { FailureDetailsContext } from "./ui/panel/failureDetails";

/**
 * Runs the single-chunk retry for each id with at most SCAN_EXTRACT_WINDOW calls in flight. A rejected
 * retry is skipped so the rest still run; the chunk's own row shows whether its retry failed. Once `shouldStop`
 * is true, no further retry starts: a fatal reason would fail the same way again.
 */
async function retryChunksInWindow(
  chunkIds: readonly number[],
  retry: (chunkId: number) => void | Promise<void>,
  shouldStop: () => boolean,
): Promise<void> {
  const queue = chunkIds.values();
  const worker = async (): Promise<void> => {
    for (const chunkId of queue) {
      if (shouldStop()) return;
      try {
        await retry(chunkId);
      } catch {
        // Skipped on purpose: the next chunk still gets its retry.
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(SCAN_EXTRACT_WINDOW, chunkIds.length) }, worker));
}

/** Error class userMessage maps each scan failure reason from. */
const REASON_ERROR_NAME: Record<ErrorReason, string> = { timeout: "TimeoutError", auth: "AuthError", failed: "Error" };

/** Context lines of a failed scan's Details block: the failed job's id and failure time, each when stored. */
function failureContextOf(failure: ScanFailure): FailureDetailsContext {
  return {
    ...(failure.jobId === undefined ? {} : { jobId: String(failure.jobId) }),
    ...(failure.time === undefined ? {} : { time: failure.time }),
    ...(failure.error === undefined ? {} : { error: failure.error }),
  };
}

/**
 * Banner status, mapped copy and, for a failed job, its copyable details of a failed scan: a timeout is
 * offline; auth and other failures are errors. A failed scan's copy comes from its job's code; the other
 * reasons come from userMessage, fed an Error of the reason's class.
 */
function scanFailure(
  error: Extract<PanelStatus, { kind: "error" }>,
): { status: "error" | "offline"; message: string; details?: string; action?: FailureAction } {
  if (error.reason === "failed") {
    const copy = scanFailureCopy(error.failure);
    return { status: "error", message: copy.message, details: copy.details, ...(copy.action === undefined ? {} : { action: copy.action }) };
  }
  const err = new Error(error.reason);
  err.name = REASON_ERROR_NAME[error.reason];
  return { status: error.reason === "timeout" ? "offline" : "error", message: userMessage(err) };
}

/**
 * The topics of the knowledge graph that hold the page's concepts: each topic keeps only its page concept refs,
 * and a topic with no page concept below it drops out.
 */
function topicsOnPage(topics: readonly GraphTopicOut[], conceptIds: ReadonlySet<number>): GraphTopicOut[] {
  return topics.flatMap((topic) => {
    const children = topicsOnPage(topic.children, conceptIds);
    const concepts = topic.concepts.filter((ref) => conceptIds.has(ref.id));
    return concepts.length === 0 && children.length === 0 ? [] : [{ ...topic, concepts, children }];
  });
}

/** The graph view data of a loaded page graph: its topics on the page, its concept refs as concepts with their page contexts, the page's points and mentions, and the rows' marks, definitions and detail read. */
function graphViewDataOf(state: PanelState, page: GraphPageOut, handlers: PanelHandlers): GraphViewData {
  return {
    topics: topicsOnPage(state.graphTopics ?? [], new Set(page.concepts.map((ref) => ref.id))),
    concepts: page.concepts.map((ref) => ({
      ...ref,
      edges: [],
      points: [],
      contexts: page.contexts.filter((context) => context.concept_id === ref.id).map(({ id, text }) => ({ id, text })),
    })),
    points: page.points,
    mentions: page.mentions,
    listActions: state.examMode === true || handlers.pickList === undefined ? undefined : { pickList: handlers.pickList },
    conceptStates: state.conceptStates,
    definitions: state.definitions,
    sort: state.graphSort ?? "relevance",
    order: state.graphSortOrder ?? "direct",
    readConcept: handlers.onGraphConcept,
    reportWrong: handlers.onReportWrong,
  };
}

/** Sort keys the graph rows cannot offer: a row has no date of its add or view, so only relevance, name and topic sort. */
const GRAPH_HIDDEN_SORT_KEYS: readonly SortKey[] = ["added", "viewed"];

const TEXT_SCAN_QUIZ = "Quiz me";

/** Runs one match handler call. A rejection is caught here: the handler shows its own message and the rows stay as they are. */
function settledMatchCall(call: () => void | Promise<void>): void {
  new Promise<void>((resolve) => resolve(call())).then(undefined, () => undefined);
}

/** Match block of the scan tab: the merge details with their Undo button, mounted only when the state has some and the client handler exists, and never in exam mode or when the exam read failed. Open questions are not shown. */
function matchBlockOf(state: PanelState, handlers: PanelHandlers): HTMLElement[] {
  if (state.examMode === true || state.examReadFailed === true) return [];
  const merges = state.mergeReasons ?? [];
  const { onUndoMerge } = handlers;
  if (onUndoMerge === undefined) return [];
  if (merges.length === 0) return [];
  return [
    mountPreact(MatchSection, {
      merges,
      onUndo: (mergeId) => settledMatchCall(() => onUndoMerge(mergeId)),
    }),
  ];
}

/**
 * Scan tab: the Scan page button leftmost with the shared sort control right-aligned on the same row,
 * the page's graph view under it. A failed scan shows its banner
 * on the tab instead of the raw status line; a scan in flight shows nothing under the button, the
 * strip owns the caption.
 */
export function renderScanTab(state: PanelState, handlers: PanelHandlers): HTMLElement {
  // The tab, the results section and the status slot are kept across draws, so a kept host inside them (graph, note field) is not moved.
  const tab = keptElement("scan-tab", () => el("div", undefined, "scan-tab"));
  const scanning = state.status.kind === "scanning";
  const failure = state.status.kind === "error" ? scanFailure(state.status) : null;
  const failedScan = state.status.kind === "error" && state.status.reason === "failed";
  // A fatal reason that stopped the scan is the strip's error, even when the scan itself ended without a failed status.
  const fatalCopy = state.scanFatal === undefined ? null : scanFailureCopy(state.scanFatal);
  // The strip shows a failed scan's error text only when the scan state exists; otherwise the banner keeps it.
  const stripShowsError = (failedScan || fatalCopy !== null) && state.scan !== undefined;
  const stripFailure = fatalCopy ?? (stripShowsError ? failure : null);
  // A server down disables the Scan page button with its hint. A scan in flight does not: the jobs line shows it, and the boot script ignores a second call.
  const serverDown = state.link?.serverUp === false;
  const screen = keptElement("scan-results", () => el("section", undefined, "scan-results"));
  const toolbar = el("div", undefined, "scan-toolbar");
  toolbar.append(button(TEXT_SCAN_RESULTS[1], () => void handlers.onScan(), "primary scan-page", serverDown));
  const sortRow = el("div", undefined, "sort-row");
  sortRow.append(
    renderSortControl({
      sort: state.graphSort ?? "relevance",
      order: state.graphSortOrder ?? "direct",
      hidden: GRAPH_HIDDEN_SORT_KEYS,
      onChange: (sort, order) => handlers.onGraphSort?.(sort, order),
    }),
  );
  toolbar.append(sortRow);
  // Quiz me is a list action too: exam mode shows none of them. It follows the sort row, so at compact width
  // it wraps to the second line and the Tab order stays the visual order.
  if (!examLocked(state) && handlers.onScanQuiz !== undefined) {
    const onScanQuiz = handlers.onScanQuiz;
    toolbar.append(button(TEXT_SCAN_QUIZ, () => void onScanQuiz(), "scan-quiz", serverDown));
  }
  const screenNodes: HTMLElement[] = [toolbar];
  if (serverDown) screenNodes.push(el("span", SCAN_STATUS_COPY.scanPageDisabledHint, "scan-page-hint"));
  // A loaded page graph stays on the tab under a failed scan's banner.
  // The Quiz me run replaces the rows on this tab until Stop closes it.
  if (!examLocked(state) && state.reviewQuiz != null && handlers.quizRun !== undefined) {
    screenNodes.push(renderReviewQuiz(state.reviewQuiz, handlers.quizRun));
  } else if (state.graph != null) {
    const graphHost = keptElement("scan-graph", () => el("div", undefined, "scan-graph"));
    screenNodes.push(renderGraphView(graphViewDataOf(state, state.graph, handlers), graphHost));
  }
  screenNodes.push(...matchBlockOf(state, handlers));
  // The usage line appears once the scan has finished: no line while a scan runs or before its first end.
  if (state.scanUsage !== undefined) screenNodes.push(el("p", scanUsageText(state.scanUsage), "scan-usage"));
  if (failure !== null && !stripShowsError) {
    screenNodes.push(el("p", failure.message, failure.status === "offline" ? "banner warn" : "banner err"));
  } else if (state.graph == null && !scanning && state.scan?.running !== true && state.status.kind === "idle") {
    screenNodes.push(el("p", state.graphLoading === true ? SCAN_STATE_STRINGS.loadingConcepts : TEXT_SCAN_RESULTS[26], "empty"));
  }
  syncChildren(screen, screenNodes);
  // The one status slot: the scan strip while a scan has chunks, and the server-unreachable banner. It is the first child, above the Scan page button.
  const slot = keptElement("scan-status-slot", () => el("div", undefined, "scan-status-slot"));
  const slotNodes: HTMLElement[] = [];
  if (state.scan !== undefined) {
    slotNodes.push(renderScanStrip({
      running: state.scan.running,
      stopped: state.scan.stopped === true,
      failed: failure !== null || fatalCopy !== null || state.rowsLoadFailed === true,
      chunks: state.scan.chunks,
      onStop: () => void handlers.onScanStop?.(),
      onRetryChunk: (chunkId) => void handlers.onScanRetryChunk?.(chunkId),
      onRetryScan: () => void handlers.onScan(),
      // Each failed chunk gets the single-chunk retry; no new scan and no classify call. The window stops at the first fatal reason a retry ends with.
      onRetryFailed: () => {
        const failedIds = (state.scan?.chunks ?? []).filter((chunk) => chunk.state === "failed").map((chunk) => chunk.chunkId);
        const fatalBefore = state.scanFatal;
        void retryChunksInWindow(
          failedIds,
          (chunkId) => handlers.onScanRetryChunk?.(chunkId),
          () => state.scanFatal !== undefined && state.scanFatal !== fatalBefore,
        );
      },
      ...(stripFailure?.details === undefined ? {} : { failureDetails: stripFailure.details }),
      ...(state.status.kind === "error" && state.status.failure !== undefined ? { failureContext: failureContextOf(state.status.failure) } : {}),
      ...(stripFailure !== null ? { errorText: stripFailure.message } : {}),
      ...(stripFailure?.action !== undefined ? { errorAction: stripFailure.action } : {}),
      ...(state.scanFatal === undefined ? {} : { fatalCode: state.scanFatal.code }),
      // The failure's next step names its Settings page: the cloud key or the local models.
      onOpenSettings: (page) => void handlers.onOpenSettingsPage?.(page),
      ...(state.engineMissing === undefined ? {} : { engineMissing: state.engineMissing }),
      ...(state.scanLeftOut === undefined ? {} : { leftOut: state.scanLeftOut }),
    }));
  }
  if (serverDown) slotNodes.push(errorBanner(SCAN_STATUS_COPY.serverUnreachable));
  syncChildren(slot, slotNodes);
  const tabNodes: HTMLElement[] = [screen];
  // A stored engine note means no engine ran for the last call: matching is paused, and the note names why.
  const missing = state.storedEngineMissing ?? null;
  if (missing !== null) tabNodes.push(el("p", `${SCAN_STATE_STRINGS.matchPaused} ${ENGINE_MISSING_TEXT[missing]}`, "match-paused"));
  // One line per cloud level with a stored answer: the setup that answered it, or why every try failed.
  for (const level of CLOUD_LEVELS) {
    const answer = state.answeredBy?.[level];
    if (answer !== undefined) tabNodes.push(el("p", answeredByText(level, answer), "answered-by"));
  }
  // The status line is the strip's job while a strip exists; without one, the line keeps the state word.
  if (failure === null && state.scan === undefined) tabNodes.push(el("p", statusText(state.status), "status"));
  // The status slot is the first child, above the Scan page button, and only when it has a node.
  syncChildren(tab, slot.childElementCount > 0 ? [slot, ...tabNodes] : tabNodes);
  return tab;
}
