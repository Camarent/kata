import type { CourseLink, ModelhostRequest, ModelhostResult, ReviewRow } from "./messages";
import type { ScanTopic } from "./scanSession";
import type { MarkOutcome } from "./offlineQueue";
import type { ModelhostEngine } from "./coreClient";
import type { Session } from "./types";
import { button, el } from "./ui/dom";
import { EXAM_MODE_TEXT, REVIEW_QUIZ_EMPTY, SCAN_RESULTS_TEXT } from "./ui/strings";
import { userMessage } from "./ui/userMessage";
import type { ExamResult, MiniQuestion, NamedList, ReviewSortChoice } from "./coreClientTypes";
import type { QuizRunActions, QuizRunProps } from "./ui/panel/quizRun";
import { DEFAULT_REVIEW_SORT } from "./coreClientTypes";
import { renderConnection, type ConnectionDetailProps } from "./ui/panel/connection";
import type { IgnoredRowView } from "./ui/panel/ignoredList";
import type { QueuedMarkView } from "./ui/panel/offlineQueue";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { TrackDetailView } from "./ui/panel/trackDetail";
import type { TrackSortKey, TracksTabProps } from "./ui/panel/tracksTab";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { routeScreen } from "./ui/panel/router";
import { TabBar } from "./ui/panel/TabBar";
import { mountPreact } from "./ui/jsx/mount";
import { renderExamModeSwitch } from "./ui/panel/examModeSwitch";
import type { ExamModeResultProps } from "./ui/panel/examModeResult";
import type { ExamModeProposalRow } from "./ui/panel/examModeProposals";
import { drawScreen } from "./ui/panel/screens";
import type { ScanResultRow, ScanResultsStatus } from "./ui/panel/scanResults";
import { renderScanStrip, type ScanStripChunk } from "./ui/panel/scanStrip";
import { ERROR_TEXT, SCANNING_TEXT, partialText, type ErrorReason } from "./ui/panel/statusText";
import { jobFailureText, renderLocalModelSettings, type LocalModelView } from "./sidepanelLocalModel";
import { renderCloudKeySettings, type CloudKeyView } from "./ui/panel/CloudKeyForm";
import {
  renderSettingsAppearance,
  renderSettingsConnection,
  renderSettingsJokes,
  renderSettingsSites,
  renderSignOutConfirm,
  type ThemeChoice,
} from "./ui/panel/settingsPages";

/** Panel-only exam texts: the Settings button that opens the entry form, and the score line label. */
const EXAM_ENTRY_OPEN = "Enter exam result";
const EXAM_SCORE_LABEL = "Score:";

/** One scanned block: its topic when tagged, and whether the user already knows it. */
export interface PanelRow {
  blockId: string;
  topic: ScanTopic | null;
  known: boolean | null;
  reason?: string;
  /** Text of the page heading the block sits under; the results group by it. */
  heading?: string;
  /** Concept the block's state icons set; absent when no concept of the block matched. */
  conceptId?: number;
}

/** Live progress of the chunk scan: the latest state per chunk in arrival order; `running` while the scan is in flight. */
export interface ScanProgress {
  running: boolean;
  /** Set by Stop (panel:scanCancel); a new scan starts without it. */
  stopped?: boolean;
  chunks: ScanStripChunk[];
}

/** Status line shown above the results. */
type PanelStatus =
  | { kind: "idle" }
  | { kind: "scanning" }
  | { kind: "partial"; done: number; total: number }
  | { kind: "error"; reason: "timeout" | "auth" | "failed" }
  | { kind: "notice"; text: string };

/**
 * A track screen the Tracks tab opened: the detail of one track, the create form, or the add-source
 * and quiz screens the detail opened for that track.
 */
export type TrackScreen =
  | { kind: "detail"; trackId: number }
  | { kind: "create" }
  | { kind: "source-add"; trackId: number }
  | { kind: "quiz"; trackId: number };

/**
 * Everything the panel draws. `session` null means signed out. `changing` true shows the
 * sign-in form over a live session (change server). `tab` is the current tab (default scan);
 * `review` non-null shows the Review tab with those rows.
 */
export interface PanelState {
  session: Session | null;
  rows: PanelRow[];
  status: PanelStatus;
  /** Chunk progress of the scan in flight or the last one; unset before the first scan. */
  scan?: ScanProgress;
  changing?: boolean;
  /** The server URL the owner typed in the last sign-in try; re-filled on failure. */
  pendingUrl?: string;
  tab?: PanelTab;
  review?: ReviewRow[] | null;
  /** Quiz me run opened from the Review tab; null or unset when no such run is open. */
  reviewQuiz?: ReviewQuizRun | null;
  /** Sort of the review list; unset means DEFAULT_REVIEW_SORT. */
  reviewSort?: ReviewSortChoice;
  courses?: CourseLink[];
  /** True when the courses could not be loaded; the Courses tab then shows its could-not-load text. */
  coursesFailed?: boolean;
  /** Sort key of the courses list; unset means name. */
  coursesSort?: SortKey;
  /** Sort direction of the courses list; unset means direct. */
  coursesOrder?: SortOrder;
  /** Course limit of the server; the Courses tab shows "n of limit" when it is above 0. */
  courseLimit?: number;
  /** Courses counted against the limit; defaults to the number of listed courses. */
  courseTotal?: number;
  /** Course the Courses tab opened: its course page replaces the list; null or unset shows the list. */
  coursePage?: { title: string; version: number } | null;
  /** True while the generate-course screen is open; it replaces the Courses tab. */
  courseGenerate?: boolean;
  /** Named lists of the Courses tab Lists section; unset means still loading. */
  lists?: NamedList[];
  /** The list the Courses tab opened: its list-detail screen replaces the tab; null or unset shows the tab. */
  listScreen?: { name: string } | null;
  /** Server link and unsynced count; when set, the connection detail shows under the header. */
  link?: ConnectionDetailProps;
  /** Marks waiting in the offline queue; non-null means the Not synced marks screen. */
  queue?: QueuedMarkView[] | null;
  /** Tracks tab state and rows; unset means still loading. */
  tracks?: TracksTabProps;
  /** Loaded tracks by id for the detail screen; a track missing here shows the detail's loading state. */
  trackViews?: Record<number, TrackDetailView>;
  /** Track screen the Tracks tab opened: one track's detail, or the create form; null or unset shows the list. */
  trackScreen?: TrackScreen | null;
  /** Settings page drawn in place of the settings home; null or unset shows the home. */
  settingsPage?: SettingsPage | null;
  /** Reason the last "Add this site" was refused; shown on the sites page until the next try. */
  sitesError?: string | null;
  /** Exam screen the Settings tab opened: the entry form (failed after a refused save) or a stored result. */
  examScreen?:
    | { kind: "entry"; failed: boolean }
    | { kind: "result"; result: ExamResult; confirmFailed?: boolean }
    | { kind: "em-result"; result: ExamModeResultProps }
    | { kind: "em-proposals"; rows: ExamModeProposalRow[] }
    | null;
  /** Block ids the user marked "I know this" this session; their rows stay known across a re-scan. */
  knownBlocks?: Set<string>;
  /** Ignored concepts for the ignored list page. */
  ignored?: IgnoredRowView[];
  /** Exam mode is on; the settings tab draws its switch in this state. */
  examMode?: boolean;
  /** Local model settings, last probe and notice; the settings tab draws its section from this. */
  localModel?: LocalModelView;
  /** Cloud key page: masked key, today's add-on usage and notice; drawn when the cloud key settings page is open. */
  cloudKey?: CloudKeyView;
  /** Values the store-backed settings pages show; read when one of those pages opens. */
  settings?: SettingsView;
  /** Sign-out confirm on the connection page: null or unset shows the page; failed after a refused sign-out. */
  signOutConfirm?: { failed: boolean } | null;
}

/** Values of the store-backed settings pages: auto-scan sites, joke switch and theme. */
export interface SettingsView {
  sites: string[];
  jokesEnabled: boolean;
  jokeIntervalHours: number;
  theme: ThemeChoice;
}

import type { PanelHandlers, PanelTab, ServerFormInput, SettingsPageHandlers, SignInInput } from "./types";
export type { PanelHandlers, PanelTab, ServerFormInput, SignInInput } from "./types";

/** Status line text; errors name the cause in plain words. */
function statusText(status: PanelStatus): string {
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

/** Engines the "Use engine" choice offers, in menu order. */
const MODELHOST_ENGINES: ModelhostEngine[] = ["ollama", "strata", "none"];

/** True only for an engine name the modelhost accepts; a select value outside the list is refused. */
function isModelhostEngine(value: string): value is ModelhostEngine {
  return MODELHOST_ENGINES.some((choice) => choice === value);
}

/** Text for one fit figure: yes, no, or unknown when the figure is null or absent. */
function fitText(figure: unknown): string {
  if (figure === true) return "fits";
  if (figure === false) return "does not fit";
  return "unknown";
}

/** One row per measured model from a capabilities document; absent or malformed entries show nothing. */
function renderModelFits(capabilities: Record<string, unknown> | undefined): HTMLElement {
  const list = el("ul", undefined, "models");
  const models = capabilities?.models;
  if (typeof models !== "object" || models === null) return list;
  for (const [name, entry] of Object.entries(models)) {
    const fields = typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>) : {};
    const text = `${name}: alone ${fitText(fields.fits_alone)}, together ${fitText(fields.fits_together)}`;
    list.append(el("li", text, "model"));
  }
  return list;
}

/**
 * Local model section: Start, Measure, Status and Use engine (with its engine choice). Each button
 * runs one modelhost job and shows its text and the per-model fits; buttons wait while a job runs.
 */
function renderLocalModel(handlers: PanelHandlers): HTMLElement {
  const section = el("section", undefined, "local-model");
  section.append(el("h2", "Local model"));
  const text = el("p", undefined, "modelhost-text");
  const models = el("div", undefined, "modelhost-models");
  const engine = el("select", undefined, "modelhost-engine");
  engine.setAttribute("aria-label", "Engine");
  for (const choice of MODELHOST_ENGINES) engine.append(el("option", choice));
  const actions: HTMLButtonElement[] = [];
  const run = async (request: ModelhostRequest): Promise<void> => {
    for (const button of actions) button.disabled = true;
    text.textContent = "Working...";
    try {
      const result = await handlers.onModelhost(request);
      if (result === "pending") {
        text.textContent = "waiting for the PC worker";
        models.replaceChildren();
      } else if ("failed" in result) {
        text.textContent = jobFailureText(result.reason);
        models.replaceChildren();
      } else {
        text.textContent = result.text;
        models.replaceChildren(renderModelFits(result.capabilities));
      }
    } catch (err) {
      text.textContent = userMessage(err);
      models.replaceChildren();
    } finally {
      for (const button of actions) button.disabled = false;
    }
  };
  const button = (label: string, className: string, request: () => ModelhostRequest | null): HTMLButtonElement => {
    const node = el("button", label, `btn ${className}`);
    node.type = "button";
    node.addEventListener("click", () => {
      const built = request();
      if (built !== null) void run(built);
    });
    actions.push(node);
    return node;
  };
  const useEngine = button("Use engine", "modelhost-use", () =>
    isModelhostEngine(engine.value) ? { action: "use", engine: engine.value } : null,
  );
  section.append(
    button("Start", "modelhost-start", () => ({ action: "start" })),
    button("Measure", "modelhost-measure", () => ({ action: "measure" })),
    button("Status", "modelhost-status", () => ({ action: "status" })),
    engine,
    useEngine,
    text,
    models,
  );
  return section;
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
function renderScanTab(state: PanelState, handlers: PanelHandlers): HTMLElement {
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
function renderCoursesView(state: PanelState, handlers: PanelHandlers): HTMLElement {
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

/** Review tab Quiz me run: its status, the mini quiz questions loaded and the index of the shown one. */
export interface ReviewQuizRun {
  status: "loading" | "ready" | "empty" | "error";
  questions: MiniQuestion[];
  index: number;
}

/** Quiz me run on the Review tab: the quiz-run screen with the loaded questions, or the plain no-questions line. */
function renderReviewQuiz(run: ReviewQuizRun, quizRun: QuizRunActions): HTMLElement {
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
function renderTracksView(state: PanelState, handlers: PanelHandlers): HTMLElement {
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
function renderSettingsView(state: PanelState, handlers: PanelHandlers): HTMLElement {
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

/** Tab the panel shows: the review rows win over the stored tab. */
function currentTab(state: PanelState): PanelTab {
  return state.review != null ? "review" : (state.tab ?? "scan");
}

/** A text input's typed value, focus and caret, kept across a redraw. */
interface InputSnapshot {
  value: string;
  focused: boolean;
  selection: [number, number] | null;
}

/** The local model sections: the modelhost section and the settings form. Only their inputs keep typed values across a redraw. */
const LOCAL_MODEL_SECTIONS = "section.local-model, section.local-model-settings";

/** The labelled inputs inside the local model sections of root. */
function localModelInputs(root: HTMLElement): HTMLInputElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(LOCAL_MODEL_SECTIONS)).flatMap((section) =>
    Array.from(section.querySelectorAll<HTMLInputElement>("input[aria-label]")),
  );
}

/** The local model inputs by aria-label (each field names itself uniquely), read before a redraw. */
function snapshotInputs(root: HTMLElement): Map<string, InputSnapshot> {
  const snapshot = new Map<string, InputSnapshot>();
  localModelInputs(root).forEach((input) => {
    const { selectionStart, selectionEnd } = input;
    snapshot.set(input.getAttribute("aria-label") ?? "", {
      value: input.value,
      focused: document.activeElement === input,
      selection: selectionStart === null || selectionEnd === null ? null : [selectionStart, selectionEnd],
    });
  });
  return snapshot;
}

/** Puts the typed values, focus and caret back into the rebuilt inputs; an input with no snapshot is left alone. */
function restoreInputs(root: HTMLElement, snapshot: Map<string, InputSnapshot>): void {
  localModelInputs(root).forEach((input) => {
    const saved = snapshot.get(input.getAttribute("aria-label") ?? "");
    if (saved === undefined) return;
    input.value = saved.value;
    if (!saved.focused) return;
    input.focus();
    if (saved.selection !== null) input.setSelectionRange(saved.selection[0], saved.selection[1]);
  });
}

/** Draws the panel into root: sign-in form when signed out, else the tab bar and the current tab's screen. */
export function renderPanel(root: HTMLElement, state: PanelState, handlers: PanelHandlers): void {
  const typed = snapshotInputs(root);
  drawPanel(root, state, handlers);
  // A successful save wins on the draw while state.localModel.saved is set: its stored values replace what was typed.
  // The save handler clears the flag after that draw, so later draws keep the typed values.
  if (state.localModel?.saved !== true) restoreInputs(root, typed);
}

function drawPanel(root: HTMLElement, state: PanelState, handlers: PanelHandlers): void {
  root.replaceChildren();
  if (state.session === null || state.changing) {
    const prefill = state.pendingUrl ?? state.session?.baseUrl ?? "";
    // Signed out after an error shows the signed-out notice; a first run shows the sign-in form.
    if (state.session === null && state.status.kind === "error") {
      root.append(routeScreen("signed-out", { prefill }, handlers));
    } else {
      root.append(routeScreen("signin", { prefill, canCancel: state.session !== null }, handlers));
    }
    if (state.status.kind === "error" || state.status.kind === "notice") {
      root.append(el("p", statusText(state.status), "status"));
    }
    return;
  }
  if (state.queue != null) {
    root.append(routeScreen("offline-queue", { marks: state.queue }, handlers));
    return;
  }
  const tab = currentTab(state);
  root.append(renderConnection(state.session, state.link, handlers));
  if (state.link !== undefined) root.append(routeScreen("conn-detail", state.link, handlers));
  root.append(mountPreact(TabBar, { current: tab, onTab: handlers.onTab }));
  if (tab === "review") {
    const serverDown = state.link?.serverUp === false;
    if (state.reviewQuiz != null && handlers.quizRun !== undefined) {
      root.append(renderReviewQuiz(state.reviewQuiz, handlers.quizRun));
    } else {
      root.append(
        routeScreen(
          "review",
          { rows: state.review ?? [], sort: state.reviewSort ?? DEFAULT_REVIEW_SORT, serverDown },
          { onSet: handlers.onSetConcept, onSort: handlers.onReviewSort, onQuiz: handlers.onReviewQuiz },
        ),
      );
    }
  } else if (tab === "courses") {
    root.append(renderCoursesView(state, handlers));
  } else if (tab === "tracks") {
    root.append(renderTracksView(state, handlers));
  } else if (tab === "settings") {
    root.append(renderSettingsView(state, handlers));
  } else {
    root.append(renderScanTab(state, handlers));
  }
}
