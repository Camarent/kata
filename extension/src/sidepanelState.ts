import type { ConceptRecord, OpenQuestion } from "./coreClientLearningRecord";
import type { StudyDailyOut } from "./coreClientStudyFront";
import type { EngineMissing } from "./engineStatus";
import type { MonthUseLoad } from "./monthUse";
import type { PriceEdits } from "./prices";
import type { AnsweredByLevels } from "./answeredBy";
import type { ListEditError } from "./ui/panel/listEdit";
import type { HeaderMenuState } from "./ui/panel/connection";
import type { ProposalEmptyReason } from "./ui/panel/examModeProposals";
import type { ScanUsage } from "./scanUsage";
import type { CourseLink, ReviewRow } from "./messages";
import type { PathOut } from "./coreClientPath";
import type { CourseConcept } from "./coreClientCourses";
import type { MiniQuizScope } from "./coreClientTracks";
import type { GraphPageOut, GraphTopicOut } from "./coreClient";
import type { AllowedSource, ExamResult, ListItem, MatchQuestion, MergeReason, NamedList, ReviewSortChoice } from "./coreClientTypes";
import type { PanelTab, Session } from "./types";
import type { ConnectionDetailProps } from "./ui/panel/connection";
import type { CloudSetupsView } from "./ui/panel/CloudSetupsPage";
import type { ExamModeProposalRow } from "./ui/panel/examModeProposals";
import type { ExamImportConfirmProps } from "./ui/panel/examImportConfirm";
import type { FailureError, ProviderOutcome } from "./ui/failureMessages";
import type { ExamModeResultProps } from "./ui/panel/examModeResult";
import type { IgnoredRowView } from "./ui/panel/ignoredList";
import type { LocalModelView } from "./ui/panel/LocalModelForm";
import type { QueuedMarkView } from "./ui/panel/offlineQueue";
import type { ScanStripChunk } from "./ui/panel/scanStrip";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { ReminderSettings } from "./reminder";
import type { ThemeChoice } from "./ui/panel/settingsPages";
import type { ChoiceRun } from "./ui/choiceQuizRun";
import type { TrackDetailView } from "./ui/panel/trackDetail";
import type { TracksTabProps } from "./ui/panel/tracksTab";
import type { SortKey, SortOrder } from "./ui/sortControl";
import type { TrackTree } from "./trackTree";
import type { DatedGoal } from "./weeklyPace";
import type { FirstRunRecord } from "./firstRun";

/** Outcome of the last "Add" on the Allowed sources page; null until the first try. */
export type QuizSourceNotice = { kind: "refused" } | { kind: "accepted" } | { kind: "pending" } | { kind: "failed"; text: string };

/** The add-a-source form: the typed address, whether a request runs, and the last outcome. */
export type QuizSourceAddState = {
  address: string;
  busy: boolean;
  notice: QuizSourceNotice | null;
};

/** The course page the Courses tab opened: its title and version, and its concepts once loaded. */
export interface CoursePageState {
  title: string;
  version: number;
  /** Concepts of the course; unset until the load answers. */
  concepts?: CourseConcept[];
  /** True when the concepts could not be loaded: the page shows a plain line. */
  conceptsFailed?: boolean;
}

/** The course preview the Courses tab opened: which course, and its concepts once loaded. */
export interface CoursePreviewState {
  courseId: number;
  title: string;
  version: number;
  /** Concepts of the course; unset until the load answers. */
  concepts?: CourseConcept[];
  /** True when the concepts could not be loaded: the preview shows its could-not-load line. */
  conceptsFailed?: boolean;
}

/** The open path of a path course: the course id, the path once read, and the panel's own view flags of it. */
export interface CoursePathState {
  courseId: number;
  /** The path the core sent; unset while the first read runs. */
  path?: PathOut;
  /** True when the read failed with no path shown yet; shows the could-not-load line with Try again. */
  loadFailed?: boolean;
  /** True while the outline is open on an accepted path (Edit outline was pressed). */
  editing?: boolean;
  /** True when the poll stopped waiting on a path still in progress; shows the wait line with Check again. */
  waitEnded?: boolean;
}

/** The list-detail screen the Courses tab opened: its name, and its concepts once loaded. */
export interface ListScreenState {
  name: string;
  /** Concepts of the list in order; unset until the load answers. */
  items?: ListItem[];
  /** True when the items could not be loaded: the detail shows its could-not-load line. */
  itemsFailed?: boolean;
  /** True while the delete-list screen is open over this detail. */
  deleteOpen?: boolean;
  /** True when the last delete-list call was refused: the delete screen shows its error line. */
  deleteFailed?: boolean;
  /** The rename-list screen over this detail: the typed name and the error of the last save. Unset or null when closed. */
  rename?: { name: string; error: ListEditError } | null;
}

/** Live progress of the chunk scan: the latest state per chunk in arrival order; `running` while the scan is in flight. */
export interface ScanProgress {
  running: boolean;
  /** Set by Stop (panel:scanCancel); a new scan starts without it. */
  stopped?: boolean;
  /** Id of the scan run the strip shows, from its progress events; absent until one arrives. */
  scanId?: string;
  /** Ids of the scan runs Stop cancelled: their late events stay held; a run with another id is a new scan. */
  cancelledScanIds?: ReadonlyArray<string>;
  /** Set on a scan the panel started: its progress events never end it; onScan ends it after the graph read. */
  panelOwned?: boolean;
  chunks: ScanStripChunk[];
}

/**
 * The failed job a scan error came from: its stored failure code (absent when it stored none, the
 * unknown copy is used), the provider outcomes it stored, and, when the scan ended on the job, its
 * id and the ISO time it was reported failed.
 */
export interface ScanFailure {
  code?: string;
  /** Set only when the failed scan has no code or its code has no copy: the error's class name and message. */
  error?: FailureError;
  detail: ProviderOutcome[];
  jobId?: number;
  time?: string;
}

/** Counts of the parts a finished scan left out, shown as lines under the strip. */
export interface ScanLeftOut {
  /** Blocks the secret filter kept out of the page read. */
  secretBlocks: number;
  /** Lines of the extract answers that could not be read. */
  badLines: number;
  /** Chunks the classifier never saw. */
  unseen: number;
  /** Chunks the classifier saw and did not pick. */
  notPicked: number;
}

/** Status line shown above the results. `failure` is set when the failed job stored a code. */
export type PanelStatus =
  | { kind: "idle" }
  | { kind: "scanning" }
  | { kind: "partial"; done: number; total: number }
  | { kind: "error"; reason: "timeout" | "auth" | "failed"; failure?: ScanFailure }
  | { kind: "notice"; text: string };

/** A background job that ended: the scan or the quiz-source add, and whether it finished ok. The jobs line reads it. */
export interface JobEnd {
  kind: "scan" | "quiz-source";
  outcome: "done" | "failed";
}

/**
 * A track screen the Tracks tab opened: the detail of one track, the create form, or the add-source
 * and quiz screens the detail opened for that track.
 */
export type TrackScreen =
  | { kind: "detail"; trackId: number }
  | { kind: "create" }
  | {
      kind: "source-add";
      trackId: number;
      /** Why the last Use current page was refused, as fixed user copy; unset when no pick was refused. */
      reason?: string | undefined;
    }
  | {
      kind: "source-confirm";
      trackId: number;
      /** The pasted text, file text or page text; sent as the source body only when Add to track is clicked. */
      text: string;
      /** Where the text came from; unset means pasted text. */
      sourceKind?: "text" | "file" | "page";
      /** File name, or page host and path, for a file or page source; the first line is the label for pasted text. */
      label?: string;
      /** Concepts the read found, minus the ones the user removed. */
      tree: TrackTree;
      failed: boolean;
      /** Why the read failed, as fixed user copy; set only when failed. */
      reason?: string;
      /** Parts of the page the page read left out for secret text; the screen shows the count when above 0. */
      leftOut?: number | undefined;
      /** The last Add to track was refused; the tree stays and Add to track can be pressed again. */
      addFailed?: boolean;
    }
  | { kind: "quiz"; trackId: number };

/** Today tab state: the daily item count, the next step the daily read named, or the text of a failed daily read; all unset when exam mode skipped the read. */
export interface TodayState {
  dailyDue?: number;
  /** The next step of the daily read, set only when the read named one. */
  nextStep?: NonNullable<StudyDailyOut["next_step"]> | undefined;
  dailyError?: string;
}

/** Review tab Quiz me run: its status and the choice run with its picks, answers and marks. */
export interface ReviewQuizRun {
  status: "loading" | "ready" | "empty" | "error";
  /** The run as it stands: the question on screen, the pick in flight, the answers and the marks. Set once the questions load. */
  run?: ChoiceRun | undefined;
  /** Scope the questions were asked for: the open track, or undefined for the Review tab. Retry asks for the same scope. */
  scope?: MiniQuizScope | undefined;
}

/** A concept's evidence as the Today tab shows it: the loaded record, or the message of the failed load. */
export interface ConceptEvidenceView {
  conceptId: number;
  record: ConceptRecord | null;
  error: string | null;
}

/**
 * Everything the panel draws. `session` null means signed out. `changing` true shows the
 * sign-in form over a live session (change server). `tab` is the current tab (default scan);
 * `review` non-null shows the Review tab with those rows.
 */
export interface PanelState {
  session: Session | null;
  status: PanelStatus;
  /** Chunk progress of the scan in flight or the last one; unset before the first scan. */
  scan?: ScanProgress;
  /** Count of opened strips: a row load or strip end of an earlier count is stale. Unset before the first strip. */
  stripRun?: number;
  /** True when the rows load that ended the scan failed: the strip reads Failed. */
  rowsLoadFailed?: boolean;
  /** Stored page rows (graph view) of the last scanned page, reloaded after each done part; unset before the first load. */
  graph?: GraphPageOut | null;
  /** Topic tree of the knowledge graph, loaded with the graph; the graph view keeps its concepts. Unset until the graph loads. */
  graphTopics?: GraphTopicOut[] | null;
  /** Concept mark state by concept id, loaded with the page rows; a concept with no entry is New. Unset until a load. */
  conceptStates?: ReadonlyMap<number, string>;
  /** Definition by concept id, loaded with the page rows. Unset until a load. */
  definitions?: ReadonlyMap<number, string>;
  /** True while the stored page rows are read on panel open; the Scan tab shows the loading line. */
  graphLoading?: boolean;
  /**
   * The fatal failure (a code the repeat call fails with again) a chunk of the scan stored: the scan shows
   * its failure while it is set. Unset when none.
   */
  scanFatal?: ScanFailure | undefined;
  /** Parts the last finished scan left out (secret-filtered, unreadable lines, unseen and unpicked chunks); unset before one ends. */
  scanLeftOut?: ScanLeftOut | undefined;
  /** Open match questions and merge details the scan tab shows; unset until a load fills them. */
  matchQuestions?: MatchQuestion[];
  mergeReasons?: MergeReason[];
  /** Open lower questions the Today tab shows; unset until a load fills them, empty when signed out or in exam mode. */
  lowerQuestions?: OpenQuestion[];
  /** The shared user message of the last refused lower-question answer; unset when none. */
  lowerQuestionError?: string;
  /** The concept whose evidence is open: its record once loaded, or its error; unset when closed. */
  conceptEvidence?: ConceptEvidenceView | null;
  /** The engine note the last job stored, read when a scan chunk failed; the failed-chunk rows read its copy. */
  engineMissing?: EngineMissing | null;
  /** The stored engine note, kept whether or not a chunk failed: the Scan tab shows matching as paused while it is set. */
  storedEngineMissing?: EngineMissing | null;
  /** The stored answered-by record of each cloud level; the Scan tab shows one line per level that has one. Unset until boot loads them. */
  answeredBy?: AnsweredByLevels;
  /** The last background job that ended, done or failed; the jobs line shows it on every tab until the next job starts. */
  lastJob?: JobEnd | null;
  /** Open state of the header menu; the panel sets it on the first draw and keeps it across redraws. */
  headerMenu?: HeaderMenuState;
  /** Model calls and tokens of the last scan, the difference of the totals before the scan and after its rows load; unset until that load ends. */
  scanUsage?: ScanUsage;
  changing?: boolean;
  /** The server URL the owner typed in the last sign-in try; re-filled on failure. */
  pendingUrl?: string;
  tab?: PanelTab;
  review?: ReviewRow[] | null;
  /** True when the last concept tree load failed; the Library tab then shows its load-failed line. */
  reviewFailed?: boolean;
  /** Quiz me run opened from the Review tab; null or unset when no such run is open. */
  reviewQuiz?: ReviewQuizRun | null;
  /** Sort of the review list; unset means DEFAULT_REVIEW_SORT. */
  reviewSort?: ReviewSortChoice;
  /** Sort of the scan tab's graph points; unset means relevance, direct (core first). */
  graphSort?: SortKey;
  /** Sort direction of the scan tab's graph points; unset means direct. */
  graphSortOrder?: SortOrder;
  courses?: CourseLink[];
  /** True when the courses could not be loaded; the Courses tab then shows its could-not-load text. */
  coursesFailed?: boolean;
  /** True when the Courses list poll gave up waiting on a course still in progress; the Courses tab then offers Check again. */
  courseWaitEnded?: boolean;
  /** Sort key of the courses list; unset means name. */
  coursesSort?: SortKey;
  /** Sort direction of the courses list; unset means direct. */
  coursesOrder?: SortOrder;
  /** Course the Courses tab opened: its course page replaces the list; null or unset shows the list. */
  coursePage?: CoursePageState | null;
  /** The open path of a path course (Goals tab); null or unset when none is open. */
  coursePath?: CoursePathState | null;
  /** Course the Courses tab opened as the preview (course-detail screen); null or unset shows the tab or the course page. */
  coursePreview?: CoursePreviewState | null;
  /** Regenerate screen open for the preview's course; it replaces the preview until Cancel or an accepted regenerate. */
  courseRegenerate?: { courseId: number } | null;
  /** True while the generate-course screen is open; it replaces the Courses tab. */
  courseGenerate?: boolean;
  /** Named lists of the Courses tab Lists section; unset means still loading. */
  lists?: NamedList[];
  /** The list the Courses tab opened: its list-detail screen replaces the tab; null or unset shows the tab. */
  listScreen?: ListScreenState | null;
  /** New list screen (list-edit in create mode) the Courses tab opened; null or unset shows the tab. */
  listCreate?: { name: string; error: ListEditError } | null;
  /** Server link and unsynced count; when set, the connection detail shows under the header. */
  link?: ConnectionDetailProps;
  /** The month rows with their prices and limit, for the header month use; null or unset shows none (failed read, older server, exam mode). */
  monthUse?: MonthUseLoad | null;
  /** Focus mode end time (epoch ms) as stored; null or unset means focus is off. */
  focusEnds?: number | null;
  /** Marks waiting in the offline queue; non-null means the Not synced marks screen. */
  queue?: QueuedMarkView[] | null;
  /** Tracks tab state and rows; unset means still loading. */
  tracks?: TracksTabProps;
  /** Loaded tracks by id for the detail screen; a track missing here shows the detail's loading state. */
  trackViews?: Record<number, TrackDetailView>;
  /** First goal id per track, from the panel:goals replies; the detail reads its sources from this goal. */
  trackGoalIds?: Record<number, number> | undefined;
  /** The line Generate course on this track's detail shows after a refusal or a lost core; it stays on the detail. */
  trackPathNotice?: { trackId: number; text: string } | undefined;
  /** Set when the sources of a track detail were refused; the detail then shows its could-not-load state. */
  trackSourcesError?: { trackId: number } | undefined;
  /** Set when the last panel:deleteTrack of the open track detail was refused; the detail shows its error line. Cleared when a detail opens or the delete succeeds. */
  trackDeleteFailed?: boolean | undefined;
  /** Set when the last goal date save of a track detail was refused; keeps the typed date and shows the error line. Cleared when a detail opens or the save succeeds. */
  goalDateFailed?: { trackId: number; deadline: string } | undefined;
  /** Add-source send state: "reading" while a pasted source is in flight (a second submit is ignored), "failed" when it was refused or the track has no goal. Cleared when the screen closes. */
  sourceAddStatus?: "idle" | "reading" | "failed" | undefined;
  /** Paste box of the add-source screen: unset means the box is closed, a string means it is open with that text. Cleared when the screen is left or a read succeeds. */
  sourceAddDraft?: string | undefined;
  /** Track the create form saved before its goal was refused; a retry sends only the goal. Unset when no save is pending. */
  trackCreated?: { trackId: number } | undefined;
  /** Track screen the Tracks tab opened: one track's detail, or the create form; null or unset shows the list. */
  trackScreen?: TrackScreen | null;
  /** Settings page drawn in place of the settings home; null or unset shows the home. */
  settingsPage?: SettingsPage | null;
  /** Allowed sources (trusted and pending) the Allowed sources page lists; unset means still loading. */
  allowlist?: AllowedSource[] | null;
  /** Add-a-source form on the Allowed sources page: the typed address survives redraws. */
  quizSourceAdd?: QuizSourceAddState;
  /** Reason the last "Add this site" was refused; shown on the sites page until the next try. */
  sitesError?: string | null;
  /** Exam screen the Settings tab opened: the entry form (failed after a refused save) or a stored result. */
  examScreen?:
    | { kind: "entry"; failed: boolean }
    | { kind: "result"; result: ExamResult; confirmFailed?: boolean; openError?: string }
    | { kind: "em-result"; result: ExamModeResultProps }
    | { kind: "em-proposals"; rows: ExamModeProposalRow[]; reason?: ProposalEmptyReason | null }
    | { kind: "em-import"; view: ExamImportConfirmProps }
    | null;
  /** Ignored concepts for the ignored list page. */
  ignored?: IgnoredRowView[];
  /** Today tab: the daily item count or its error text, read when the tab opens; unset until then. */
  today?: TodayState;
  /** Today tab: the daily session is open in the tab in place of the suggestion. Ends on another tab, Back, or exam mode on. */
  todaySession?: boolean;
  /** Dated goals of the loaded tracks (first goal of each track), the input of the weekly pace check; unset until the tracks load. */
  paceGoals?: DatedGoal[];
  /** When the weekly pace card was last dismissed (ms since epoch), read at boot; null or unset when never. */
  paceDismissedAt?: number | null;
  /** First-run record (task-15), read at boot; null or unset means no first run is on. */
  firstRun?: FirstRunRecord | null;
  /** True when a cloud model setup or a saved local model exists; read at boot, feeds the first-run model step. */
  modelReady?: boolean;
  /** Daily reminder settings (on and time), read at boot; unset counts as the defaults (off, 09:00). */
  reminder?: ReminderSettings;
  /** Exam mode is on; the settings tab draws its switch in this state. */
  examMode?: boolean;
  /** True while the last exam-mode state read was refused or threw; the stored graph stays hidden until a read succeeds. */
  examReadFailed?: boolean;
  /** Local model settings, last probe and notice; the settings tab draws its section from this. */
  localModel?: LocalModelView;
  /** Cloud models page: setups, answered-by lines, usage, Quick and Strong lists and notice; drawn when that page is open. */
  cloudSetups?: CloudSetupsView;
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
  /** The settings page's use group: the monthly limit in USD (null: none), the edited prices and the automatic parts. */
  usage?: { limitUsd: number | null; prices: PriceEdits; rescanAutoParts: number };
}
