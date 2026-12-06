import type { PanelHandlers, SettingsPageHandlers } from "./types";
import { el, button } from "./ui/dom";
import { EXAM_MODE_TEXT, REVIEW_QUIZ_EMPTY, SCAN_RESULTS_TEXT } from "./ui/strings";
import { userMessage } from "./ui/userMessage";
import type { QuizRunActions, QuizRunProps } from "./ui/panel/quizRun";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { TrackSortKey, TracksTabProps } from "./ui/panel/tracksTab";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { routeScreen } from "./ui/panel/router";
import { renderExamModeSwitch } from "./ui/panel/examModeSwitch";
import { drawScreen } from "./ui/panel/screens";
import type { ScanResultRow, ScanResultsStatus } from "./ui/panel/scanResults";
import { renderScanStrip } from "./ui/panel/scanStrip";
import { ERROR_TEXT, SCANNING_TEXT, partialText, type ErrorReason } from "./ui/panel/statusText";
import { renderCloudKeySettings } from "./ui/panel/CloudKeyForm";
import {
  renderSettingsAppearance,
  renderSettingsConnection,
  renderSettingsJokes,
  renderSettingsSites,
  renderSignOutConfirm,
} from "./ui/panel/settingsPages";
import { renderLocalModel, renderLocalModelSettings } from "./sidepanelLocalModel";
import type { PanelRow, PanelState, PanelStatus, ReviewQuizRun, SettingsView } from "./sidepanelState";

/** Panel-only exam texts: the Settings button that opens the entry form, and the score line label. */
const EXAM_ENTRY_OPEN = "Enter exam result";
const EXAM_SCORE_LABEL = "Score:";

/** Status line text; errors name the cause in plain words. */
export function statusText(status: PanelStatus): string {
  switch (status.kind) {
    case "idle":
      return "";
    case "scanning":
      return SCANNING_TEXT;
    case "partial":
      return partialText(status.done, status.total);
    case "error":
      return ERROR_TEXT[status.reason];
    case "notice":
      return status.text;
  }
}

/** True for a block whose scan failed: no topic, with the reason the scan gave. Failed blocks are counted, not listed. */
function isFailedRow(row: PanelRow): boolean {
  return row.topic === null && row.reason !== undefined;
}

/** Scan-results row for one panel row: its topic label and known/new state. A block the user marked
 * "I know this" stays known even when a re-scan reports it new again. */
function scanResultRow(row: PanelRow, knownBlocks?: Set<string>): ScanResultRow {
  const topicId = row.topic?.id;
  const label = row.topic?.label ?? "no topic";
  return {
    label,
    subject: row.heading ?? label,
    state: row.known === true || knownBlocks?.has(row.blockId) === true ? "known" : "new",
    blockId: row.blockId,
    ...(topicId === undefined ? {} : { topicId }),
    ...(row.conceptId === undefined ? {} : { conceptId: row.conceptId }),
  };
}

/** Error class userMessage maps each scan failure reason from. */
const REASON_ERROR_NAME: Record<ErrorReason, string> = { timeout: "TimeoutError", auth: "AuthError", failed: "Error" };

/**
 * Banner status and mapped copy for a failed scan: a timeout is offline; auth and other failures are
 * errors. The copy comes from userMessage, fed an Error of the reason's class.
 */
function scanFailure(reason: ErrorReason): { status: ScanResultsStatus; message: string } {
  const err = new Error(reason);
  err.name = REASON_ERROR_NAME[reason];
  return { status: reason === "timeout" ? "offline" : "error", message: userMessage(err) };
}

/**
 * Scan tab: the scan-results screen with its one row list ("I know this" on each tagged row). A failed
 * scan shows its banner on the screen instead of the raw status line.
 */
export function renderScanTab(state: PanelState, handlers: PanelHandlers): HTMLElement {
  const tab = el("div", undefined, "scan-tab");
  const scanning = state.status.kind === "scanning";
  const rows = state.rows.filter((row) => !isFailedRow(row));
  const failedCount = state.rows.length - rows.length;
  const empty = state.rows.length === 0 && state.status.kind === "idle";
  const failure = state.status.kind === "error" ? scanFailure(state.status.reason) : null;
  // Every block failed: no concept to list, so the screen shows the error banner.
  let status: ScanResultsStatus = empty ? "empty" : "ready";
  if (rows.length === 0 && failedCount > 0) status = "error";
  if (failure !== null) status = failure.status;
  // A running scan shows the loading bar until the first chunk finishes; finished chunks list their rows at once.
  if (scanning && rows.length === 0) status = "loading";
  const screenProps = {
    status,
    rows: rows.map((row) => scanResultRow(row, state.knownBlocks)),
    failedCount,
    ...(failure === null ? {} : { message: failure.message }),
  };
  const screen = routeScreen("scan-results", screenProps, handlers);
  // A scan in flight or a server down disables the button; the boot script also ignores a second call.
  const serverDown = state.link?.serverUp === false;
  const scanButton = screen.querySelector<HTMLButtonElement>("button.scan-page");
  if (scanButton !== null) scanButton.disabled = scanning || serverDown;
  tab.append(screen);
  if (serverDown) tab.append(el("p", SCAN_RESULTS_TEXT.serverDown, "server-down"));
  // The scan strip and its failed-chunk rows sit above the results while a scan has run.
  if (state.scan !== undefined) {
    tab.prepend(
      renderScanStrip({
        running: state.scan.running,
        stopped: state.scan.stopped === true,
        chunks: state.scan.chunks,
        onStop: () => void handlers.onScanStop?.(),
        onRetryChunk: (chunkId) => void handlers.onScanRetryChunk?.(chunkId),
      }),
    );
  }
  if (failure === null) tab.append(el("p", statusText(state.status), "status"));
  return tab;
}

/** Courses tab: the ready courses with Open course and Delete; Generate course opens the generate screen. Open course shows the course page. */
export function renderCoursesView(state: PanelState, handlers: PanelHandlers): HTMLElement {
  const serverDown = state.link?.serverUp === false;
  if (state.coursePage) {
    // The course items are not in the core course list yet, so the page lists none.
    const page = { ...state.coursePage, items: [], loadFailed: false, onBack: () => handlers.onCloseCourse?.() };
    return routeScreen("course-page", page, undefined);
  }
  if (state.courseGenerate) {
    const props = {
      serverDown,
      onCancel: () => handlers.onCloseGenerate?.(),
      onDone: () => handlers.onCloseGenerate?.(),
    };
    return routeScreen("course-generate", props, handlers);
  }
  if (state.listScreen) {
    // No list-items read exists in the core client yet, so concepts never load: a list with items
    // shows the could-not-load line, an empty list shows the empty line. Never "ready" with no rows.
    const { name } = state.listScreen;
    const itemCount = state.lists?.find((list) => list.name === name)?.item_count;
    const listState = itemCount === 0 ? ("empty" as const) : ("error" as const);
    return routeScreen(
      "list-detail",
      { name, state: listState, concepts: [] },
      { onBack: () => handlers.onCloseList?.() },
    );
  }
  const props = {
    courses: state.courses ?? [],
    courseLimit: state.courseLimit,
    courseTotal: state.courseTotal,
    loadFailed: state.coursesFailed === true,
    serverDown,
    sort: state.coursesSort ?? "name",
    order: state.coursesOrder ?? "direct",
    onSort: (sort: SortKey, order: SortOrder) => handlers.onSortCourses?.(sort, order),
    onGenerate: () => handlers.onOpenGenerate?.(),
    lists: state.lists,
    onOpenList: (listName: string) => handlers.onOpenList?.(listName),
  };
  return routeScreen("courses-tab", props, handlers);
}

/** Quiz me run on the Review tab: the quiz-run screen with the loaded questions, or the plain no-questions line. */
export function renderReviewQuiz(run: ReviewQuizRun, quizRun: QuizRunActions): HTMLElement {
  if (run.status === "empty") return el("p", REVIEW_QUIZ_EMPTY, "quiz-empty");
  const question = run.questions[run.index];
  const props: QuizRunProps =
    run.status === "ready" && question !== undefined
      ? {
          state: "ready",
          question: { text: question.question, choices: question.choices, quote: "" },
          index: run.index + 1,
          total: run.questions.length,
          sourceLabel: question.source_url,
        }
      : { state: run.status === "error" ? "error" : "loading", index: 0, total: 0 };
  return routeScreen("quiz-run", props, quizRun);
}

/** Tracks tab: the state the panel holds (loading until the panel:tracks reply arrives), with its rows. */
export function renderTracksView(state: PanelState, handlers: PanelHandlers): HTMLElement {
  if (state.trackScreen?.kind === "detail" && handlers.trackDetail !== undefined) {
    const track = state.trackViews?.[state.trackScreen.trackId] ?? null;
    const serverDown = state.link?.serverUp === false;
    const props = track === null ? { state: "loading" as const, track, serverDown } : { state: "ready" as const, track, serverDown };
    return routeScreen("track-detail", props, handlers.trackDetail);
  }
  if (state.trackScreen?.kind === "source-add" && handlers.sourceAdd !== undefined) {
    return routeScreen("source-add", { status: "idle" }, handlers.sourceAdd);
  }
  if (state.trackScreen?.kind === "quiz" && handlers.quizRun !== undefined) {
    // No quiz questions are loaded yet, so the run shows its loading line.
    return routeScreen("quiz-run", { state: "loading", index: 0, total: 0 }, handlers.quizRun);
  }
  if (state.trackScreen?.kind === "create" && handlers.trackCreate !== undefined) {
    return routeScreen("track-create", { state: "form" }, handlers.trackCreate);
  }
  const props: TracksTabProps = state.tracks ?? { state: "loading", rows: [], sort: "name" };
  const actions = {
    onOpen: (trackId: number) => handlers.onOpenTrack?.(trackId),
    onNew: () => handlers.onNewTrack?.(),
    onSort: (sort: TrackSortKey, order: SortOrder) => handlers.onSortTracks?.(sort, order),
  };
  return routeScreen("tracks-tab", props, actions);
}

/** Device label the connection page shows: the panel keeps no per-device name, so it names the browser. */
const CONNECTION_DEVICE_LABEL = "This browser";

/** Source line of the jokes page: the jokes come from the core server. */
const JOKE_SOURCE_LABEL = "Core server";

/**
 * A store-backed settings page (connection, sites, jokes, appearance) or the sign-out confirm; null when
 * the open page is not one of them, so the caller falls through to the home.
 */
function settingsSubpage(state: PanelState, settings: SettingsView, handlers: SettingsPageHandlers): HTMLElement | null {
  const onBack = () => handlers.onBack();
  switch (state.settingsPage) {
    case "connection": {
      if (state.signOutConfirm != null) {
        return renderSignOutConfirm(
          { unsynced: state.queue?.length ?? 0, failed: state.signOutConfirm.failed },
          { onConfirm: () => handlers.onSignOutConfirm(), onCancel: () => handlers.onSignOutCancel() },
        );
      }
      return renderSettingsConnection(
        { baseUrl: state.session?.baseUrl ?? "", deviceLabel: CONNECTION_DEVICE_LABEL, serverUp: state.link?.serverUp !== false },
        { onSignOut: () => handlers.onSignOutOpen(), onBack },
      );
    }
    case "sites":
      return renderSettingsSites({ sites: settings.sites, error: state.sitesError ?? null }, { onRemove: (site) => void handlers.onRemoveSite(site), onAdd: () => void handlers.onAddSite(), onBack });
    case "jokes":
      return renderSettingsJokes(
        { enabled: settings.jokesEnabled, intervalHours: settings.jokeIntervalHours, source: JOKE_SOURCE_LABEL },
        {
          onToggle: (enabled) => void handlers.onToggleJokes(enabled),
          onInterval: (hours) => void handlers.onJokeInterval(hours),
          onBack,
        },
      );
    case "appearance":
      return renderSettingsAppearance({ theme: settings.theme }, { onTheme: (theme) => void handlers.onTheme(theme), onBack });
    default:
      return null;
  }
}

/** Settings tab: the ignored list or cloud key page when open, else the settings home then the local model section. */
export function renderSettingsView(state: PanelState, handlers: PanelHandlers): HTMLElement {
  const tab = el("div", undefined, "settings-tab");
  if (state.settingsPage === "ignored" && handlers.ignoredList !== undefined) {
    tab.append(routeScreen("ignored-list", { rows: state.ignored ?? [] }, handlers.ignoredList));
    return tab;
  }
  if (state.settingsPage === "cloudKey" && handlers.cloudKey !== undefined) {
    tab.append(renderCloudKeySettings(state.cloudKey, handlers.cloudKey));
    return tab;
  }
  if (state.settings !== undefined && handlers.settingsPages !== undefined) {
    const subpage = settingsSubpage(state, state.settings, handlers.settingsPages);
    if (subpage !== null) {
      tab.append(subpage);
      return tab;
    }
  }
  if (state.examScreen?.kind === "entry" && handlers.examEntry !== undefined) {
    tab.append(routeScreen("exam-result-entry", { failed: state.examScreen.failed }, handlers.examEntry));
    return tab;
  }
  if (state.examScreen?.kind === "result" && handlers.examResult !== undefined) {
    const { result, confirmFailed } = state.examScreen;
    tab.append(routeScreen("exam-result", { result, failed: confirmFailed === true }, handlers.examResult));
    if (result.score !== null) tab.append(el("p", `${EXAM_SCORE_LABEL} ${Math.round(result.score * 100)}%`, "exam-score"));
    return tab;
  }
  if (state.examScreen?.kind === "em-result" && handlers.examModeResult !== undefined) {
    tab.append(drawScreen("em-result", state.examScreen.result, handlers.examModeResult));
    return tab;
  }
  if (state.examScreen?.kind === "em-proposals" && handlers.examModeProposals !== undefined) {
    tab.append(drawScreen("em-proposals", state.examScreen.rows, handlers.examModeProposals));
    return tab;
  }
  const open = (page: SettingsPage) => {
    void handlers.onOpenSettingsPage?.(page);
  };
  tab.append(routeScreen("settings-home", undefined, { onOpen: open }));
  const onExamModeToggle = handlers.onExamModeToggle;
  if (onExamModeToggle !== undefined) {
    tab.append(renderExamModeSwitch({ on: state.examMode === true }, { onToggle: onExamModeToggle }));
  }
  // Exam mode errors (core unreachable, idle end) show here: the settings tab is where the switch lives.
  const status = state.status;
  if (status.kind === "notice" && (status.text === EXAM_MODE_TEXT.errorCore || status.text === EXAM_MODE_TEXT.errorIdle)) {
    tab.append(el("p", statusText(status), "status"));
  }
  tab.append(renderLocalModel(handlers));
  if (handlers.localModel !== undefined) tab.append(renderLocalModelSettings(state.localModel, handlers.localModel));
  const onOpenExamEntry = handlers.onOpenExamEntry;
  if (onOpenExamEntry !== undefined) tab.append(button(EXAM_ENTRY_OPEN, () => onOpenExamEntry(), "open-exam-entry"));
  return tab;
}
