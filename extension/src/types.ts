import type { CheckAnswerOut, OutlineIn, PathOut } from "./coreClientPath";
import type { ModelhostRequest, ModelhostResult, ReviewState, ScanProgressMessage } from "./messages";
import type { ReviewSortChoice } from "./coreClientTypes";
import type { BearerSource, GraphConceptOut } from "./coreClient";
import type {
  ConceptAlias,
  DecisionPoint,
  ExamResult,
  IgnoredConcept,
  Joke,
  JokeSource,
  PointIn,
  SummaryReply,
  Track,
  TrackIn,
  TrackPage,
  TrackPatch,
} from "./coreClientTypes";
import type { MarkOutcome } from "./offlineQueue";
import type { IgnoredListHandlers } from "./ui/panel/ignoredList";
import type { ExamEntryHandlers } from "./ui/panel/examEntry";
import type { ExamResultHandlers } from "./ui/panel/examResult";
import type { ExamModeResultHandlers } from "./ui/panel/examModeResult";
import type { ExamModeProposalsHandlers } from "./ui/panel/examModeProposals";
import type { ExamImportConfirmHandlers } from "./ui/panel/examImportConfirm";
import type { ReportSend } from "./ui/reportWrong";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { ReminderSettings } from "./reminder";
import type { LocalModelHandlers } from "./sidepanelLocalModel";
import type { CloudSetupsPanelHandlers } from "./sidepanelCloudSetups";
import type { ThemeChoice } from "./ui/panel/settingsPages";
import type { UsageActions } from "./ui/panel/settingsUsage";
import type { TrackSortKey } from "./ui/panel/tracksTab";
import type { SortKey, SortOrder } from "./ui/sortControl";
import type { TrackDetailHandlers } from "./ui/panel/trackDetail";
import type { TrackCreateHandlers } from "./ui/panel/trackCreate";
import type { DailyApi } from "./ui/card/cardDaily";
import type { SourceAddHandlers } from "./ui/panel/sourceAdd";
import type { SourceConfirmHandlers } from "./ui/panel/sourceConfirm";
import type { QuizRunActions } from "./ui/panel/quizRun";
import type { GraphListActions } from "./ui/panel/graphView";

/** Handlers of the Allowed sources add form; `add` sends the trimmed address and reports the outcome in state. */
export type QuizSourceAddHandlers = {
  setAddress(address: string): void;
  refuse(): void;
  add(url: string): Promise<void>;
};

/** A readable block of page text, optionally bound to its DOM element. */
export interface Block {
  id: string;
  text: string;
  el?: HTMLElement;
  /** Text of the heading the block sits under, when the page has one. */
  heading?: string;
}

/** Connection to the local kata service. */
/** The kata core the panel talks to. The bearer comes from the OIDC tokens, not from here. */
export interface Session {
  baseUrl: string;
}

/** User actions on the review screen. */
export interface ReviewHandlers {
  onSet(conceptId: number, state: ReviewState): Promise<void>;
  /** The owner changed the sort key or direction; the panel reloads the rows in that sort. */
  onSort?: (choice: ReviewSortChoice) => void | Promise<void>;
  /** The owner pressed Quiz me; the panel opens the quiz run as the track detail does. */
  onQuiz?: () => void;
  /** The owner pressed a row's evidence toggle: the panel opens or closes that row's evidence. */
  onToggleEvidence?: (conceptId: number) => void | Promise<void>;
  /** The evidence of a row loads again: after its state was set, or on Retry. */
  onReloadEvidence?: (conceptId: number) => void | Promise<void>;
}

/** Values typed into the sign-in form: the server URL only. */
export interface SignInInput {
  baseUrl: string;
}

/** Sign-in form values with the typed server URL. */
export type ServerFormInput = SignInInput;

/** Tabs of the signed-in panel: Today (one suggestion), This page (scan), Goals (tracks and courses), Library (lists and concept tree). Lists is a section of Library (design note D10). */
export type PanelTab = "today" | "scan" | "review" | "tracks" | "settings";

/** User actions the panel reports back to the caller. */
export interface PanelHandlers {
  /** The user chose a tab. */
  onTab: (tab: PanelTab) => void | Promise<void>;
  /** Today tab: the daily suggestion's button starts the daily session in the tab. */
  onStartDaily?: () => void | Promise<void>;
  /** Today tab: Back from the daily session; the count is read again and the suggestion returns. */
  onEndDaily?: () => void | Promise<void>;
  /** Today tab: Got it on the weekly pace card; stores the dismissal time and hides the card for a week. */
  onPaceGotIt?: () => void | Promise<void>;
  /** The daily client the Today tab session runs over; buildPanelHandlers always sets it. */
  dailyApi: DailyApi;
  /** The header's Focus mode button: turns focus on for the default hours, or off when it is on. */
  onFocusToggle?: () => void | Promise<void>;
  /** Sends a Report wrong from the panel graph view to the core; unset when no client is open. */
  onReportWrong?: ReportSend | undefined;
  /** Opens the list picker for concepts in a graph row or the Learn the N new button; unset when no client is open. */
  pickList?: GraphListActions["pickList"];
  /** This page's Quiz me: loads the mini quiz for the open page and draws its run on This page. */
  onScanQuiz?: () => Promise<void>;
  /** Undoes one concept merge shown on the scan tab; unset when no client is open. */
  onUndoMerge?: (mergeId: number) => void | Promise<void>;
  /** Loads the open match questions and their merge rows for the Scan tab; signed out does nothing. */
  loadMatchQuestions?: () => Promise<void>;
  /** Today tab: loads the open lower questions; signed out or in exam mode the list stays empty. */
  loadLowerQuestions?: () => Promise<void>;
  /** Answers one open lower question (true sets Learning, false keeps Known); a refused answer keeps it and sets its message. */
  onAnswerLowerQuestion?: (questionId: number, lower: boolean) => Promise<void>;
  /** Opens a concept's evidence, or closes it when it is the open one. */
  onToggleConceptEvidence?: (conceptId: number) => Promise<void>;
  /** Loads a review row's evidence again (after a state change, or Retry). */
  onReloadConceptEvidence?: (conceptId: number) => Promise<void>;
  onSignIn: (input: ServerFormInput) => void | Promise<void>;
  onDisconnect: () => void | Promise<void>;
  onChangeServer: () => void;
  onCancelChange: () => void;
  onKnown: (topicId: number) => Promise<MarkOutcome>;
  /** Trust a pending allowed source (Allowed sources page), then reload the list; a failed call keeps the last list. */
  onTrustSource?: (sourceId: number) => Promise<void>;
  /** Add-a-source form on the Allowed sources page: typing, the https refusal and the Add request. */
  quizSourceAdd?: QuizSourceAddHandlers;
  /** Remove an allowed source (Allowed sources page), then reload the list; a failed call keeps the last list. */
  onRemoveSource?: (sourceId: number) => Promise<void>;
  onScan: () => Promise<void>;
  /** Stop the scan in flight (panel:scanCancel); the Stop button of the scan strip. */
  onScanStop?: () => void | Promise<void>;
  /** Re-run one failed chunk (panel:scanRetryChunk); the Retry button of a failed-chunk row. */
  onScanRetryChunk?: (chunkId: number) => void | Promise<void>;
  /** One `scan:progress` event of the active tab: after a done chunk it reloads the stored page rows and ends the strip at the last part. */
  onScanProgress?: (message: ScanProgressMessage) => void | Promise<void>;
  onReview: () => Promise<void>;
  onSetConcept: (conceptId: number, state: ReviewState) => Promise<void>;
  /** The owner changed the review sort (panel:review with the new choice). */
  onReviewSort?: (choice: ReviewSortChoice) => Promise<void>;
  /** Review tab: the owner pressed Quiz me; the panel opens the quiz run as the track detail does. */
  onReviewQuiz?: () => void;
  onCloseReview: () => void;
  onOpenCourse: (courseId: number) => Promise<void>;
  /** Back from the course page to the Courses list. */
  onCloseCourse?: () => void;
  /** Opens the course preview (course-detail screen) from the course row of the Courses tab. */
  onOpenCoursePreview: (courseId: number) => Promise<void>;
  /** Back from the course preview to the Courses list. */
  onCloseCoursePreview?: () => void;
  /** Opens the regenerate screen for the preview's course. */
  onOpenCourseRegenerate?: (courseId: number) => void;
  /** Leaves the regenerate screen back to the preview. */
  onCloseCourseRegenerate?: () => void;
  onDeleteCourse: (courseId: number) => Promise<void>;
  /** Opens a path course's path (Goals tab row of kind path): reads it and shows its outline or lessons. */
  onOpenPath: (courseId: number) => Promise<void>;
  /** Back from the open path to the Goals tab. */
  onClosePath: () => void;
  /** The Today tab's lesson step button: opens the course's path in the Goals tab at its lessons, in place of an open track screen. */
  onOpenLessonPath?: (courseId: number) => Promise<void>;
  /** Try again of the path read, and Check again of the wait line: reads the open path again and polls while it is in progress. */
  onRetryPath: () => Promise<void>;
  /** Plans the path of a goal on a track and opens it. */
  onPlanPath: (trackId: number, goalId: number) => Promise<void>;
  /** Saves the outline rows of the open path; a failed save rejects and keeps the outline open. */
  onSaveOutline: (outline: OutlineIn) => Promise<void>;
  /** Starts the open path's course; a failed start rejects and keeps the outline open. */
  onStartPath: () => Promise<void>;
  /** Edit outline on an accepted path: shows the outline until it is saved, started or cancelled. */
  onEditOutline: () => void;
  /** Cancel of the outline: leaves the outline without saving. */
  onCancelOutline: () => void;
  /** Opens one lesson of the open path (writes it when needed); resolves to the path the core sent. */
  onOpenLesson: (lessonId: number) => Promise<PathOut>;
  /** Answers one check question of the open path; resolves to the core's answer with the path. */
  onAnswerCheck: (lessonId: number, question: number, choice: number) => Promise<CheckAnswerOut>;
  /** Opens the generate-course screen from the Courses tab. */
  onOpenGenerate?: () => void;
  /** Opens the New list screen from the Courses tab. */
  onNewList?: () => void;
  /** Check again on the Courses tab after the wait for a course ended: reloads the list and polls again while a course is in progress. */
  onCheckCourseAgain?: () => Promise<void>;
  /** Leaves the New list screen without saving (Cancel). */
  onCloseListCreate?: () => void;
  /** New list screen Save: creates the named list (panel:createList); a refusal keeps the screen with its error. */
  onCreateList?: (name: string) => Promise<void>;
  /** Leaves the generate-course screen (Cancel, or the course is queued). */
  onCloseGenerate?: () => void;
  /** Queues the course; with listId the course is built from that list's concepts. */
  onCreateCourse: (title: string, listId?: number) => Promise<void>;
  onRegenerateCourse: (courseId: number) => Promise<void>;
  onModelhost: (request: ModelhostRequest) => Promise<ModelhostResult>;
  /** Local model settings section actions; unset in tests that draw the Settings tab without it. */
  localModel?: LocalModelHandlers;
  /** Cloud key page actions; unset in tests that draw the Settings tab without it. */
  cloudKey?: CloudSetupsPanelHandlers;
  /** Connection, sites, jokes and appearance page actions; unset in tests that draw the Settings tab without it. */
  settingsPages?: SettingsPageHandlers;
  /** Bearer of the signed-in session for the settings transcript screen's core client; unset sends no bearer. */
  bearer?: BearerSource;
  /** Retry now on the connection detail and the queue screen; the button is hidden without it. */
  onRetry?: () => Promise<void>;
  /** Show unsynced marks on the connection detail; the button is hidden without it. */
  onShowQueue?: () => Promise<void>;
  /** Back on the Not synced marks screen; the button is hidden without it. */
  onCloseQueue?: () => void;
  /** Tracks, exam results and ignored concepts: each sends one panel message and returns the reply data. */
  onLoadTracks?: (opts?: { limit?: number; beforeId?: number }) => Promise<TrackPage>;
  onGetTrack?: (trackId: number) => Promise<Track>;
  onCreateTrack?: (input: TrackIn) => Promise<Track>;
  onPatchTrack?: (trackId: number, patch: TrackPatch) => Promise<Track>;
  onDeleteTrack?: (trackId: number) => Promise<void>;
  onAddDecisionPoint?: (trackId: number, input: PointIn) => Promise<DecisionPoint>;
  onAddQuizSource?: (url: string) => Promise<number>;
  onImportExamResult?: (payload: string) => Promise<ExamResult>;
  onConfirmExamResult?: (resultId: number, conceptIds: number[]) => Promise<ExamResult>;
  onDismissExamResult?: (resultId: number) => Promise<ExamResult>;
  onLoadIgnored?: () => Promise<IgnoredConcept[]>;
  onIgnoreConcept?: (conceptId: number) => Promise<void>;
  onUnignoreConcept?: (conceptId: number) => Promise<void>;
  /** Restore and Undo of the ignored list; each calls the panel messages for ignore and unignore. */
  ignoredList?: IgnoredListHandlers;
  /** Track detail screen: back, add source and quiz; the panel draws it when the Tracks tab opened a track. */
  trackDetail?: TrackDetailHandlers;
  /** Create-track form: save and cancel; the panel draws it when the Tracks tab chose New track. */
  trackCreate?: TrackCreateHandlers;
  /** Add-source screen the track detail opened: its submit and cancel; the panel draws it over the detail. */
  sourceAdd?: SourceAddHandlers;
  /** Confirm-new-topics screen the add-source submit opened: remove rows, Add to track and cancel. */
  sourceConfirm?: SourceConfirmHandlers;
  /** Quiz run screen the track detail opened: stop and finish return to the detail. */
  quizRun?: QuizRunActions;
  /** Tracks tab: the user changed the sort key; the panel re-sorts the rows it holds. */
  onSortTracks?: (sort: TrackSortKey, order: SortOrder) => void;
  /** Courses tab: the user changed the sort key or direction; the panel keeps it and redraws the list. */
  onSortCourses?: (sort: SortKey, order: SortOrder) => void;
  /** Scan tab: the user changed the sort of the graph points; the panel keeps it and redraws the graph. */
  onGraphSort?: (sort: SortKey, order: SortOrder) => void;
  /** Scan tab: the user expanded a concept row the first time; reads the concept's points and contexts from the core. */
  onGraphConcept?: (conceptId: number) => Promise<GraphConceptOut>;
  /** Panel open: reads the stored graph of the active page into the Scan tab. Queues no job. */
  loadStoredGraph?: () => Promise<void>;
  /** Courses tab Lists section: the user opened one list; the panel draws its list-detail screen. */
  onOpenList?: (listName: string) => void;
  /** Back from the list-detail screen to the Courses tab. */
  onCloseList?: () => void;
  /** List-detail screen: the user removed one concept (by its row index) from the open list. */
  onRemoveListItem?: (index: number) => void;
  /** List-detail screen: the user chose Delete list; the panel draws the delete screen. */
  onOpenListDelete?: () => void;
  /** Delete-list screen: Cancel leaves the list as it is. */
  onCloseListDelete?: () => void;
  /** Delete-list screen: the undo window passed; the panel deletes the list. */
  onConfirmDeleteList?: () => void;
  /** List-detail screen: the user chose Rename; the panel draws the rename screen. */
  onOpenListRename?: () => void;
  /** Rename-list screen: Cancel leaves the list name as it was. */
  onCloseListRename?: () => void;
  /** Rename-list screen: Save sends the typed name; a refused save keeps the screen open with its error line. */
  onRenameList?: (name: string) => void;
  /** Tracks tab: the user opened one track; the panel draws its detail screen when it has one. */
  onOpenTrack?: (trackId: number) => void;
  /** Tracks tab: the user chose New track; the panel draws the create screen when it has one. */
  onNewTrack?: () => void;
  /** Exam entry screen actions (save imports the result, cancel returns to the settings home). */
  examEntry?: ExamEntryHandlers;
  /** Exam result screen actions (Done confirms the right answers). */
  examResult?: ExamResultHandlers;
  /** Exam mode result screen (after the switch is turned off): Save, Done. */
  examModeResult?: ExamModeResultHandlers;
  /** Exam mode proposals screen (after a saved result): Confirm and Dismiss per row. */
  examModeProposals?: ExamModeProposalsHandlers;
  /** Exam file import screen: choose a file, untick questions and concepts, then Confirm or Cancel. */
  examModeImport?: ExamImportConfirmHandlers;
  /** Exam-mode panel: the user chose Import exam; the import screen opens with its file chooser. */
  onOpenExamImport?: () => void;
  /** Settings tab: the user chose Enter exam result. */
  onOpenExamEntry?: () => void;
  /** Settings home: the user opened one settings page; the panel draws it when it has a screen for it. */
  onOpenSettingsPage?: (page: SettingsPage) => void | Promise<void>;
  /** Settings home: the daily reminder switch and time; unset draws no switch. */
  reminder?: ReminderHandlers;
  /** Today tab first-run card: Skip ends the first run. */
  onFirstRunSkip?: () => void | Promise<void>;
  /** Settings tab: the user flipped the exam-mode switch; true starts exam mode, false ends it. */
  onExamModeToggle?: (next: boolean) => void;
  /** Feed tabs: aliases, page summary, jokes and concept views; each sends one panel message. */
  onListConceptAliases?: (conceptId: number) => Promise<ConceptAlias[]>;
  onAddConceptAlias?: (conceptId: number, alias: string) => Promise<ConceptAlias>;
  /** Scan results: Undo on an also-known-as line; sends the panel undoConceptMerge message. */
  onUndoConceptMerge?: (mergeId: number) => Promise<void>;
  onMarkConceptViewed?: (conceptId: number) => Promise<void>;
  onRequestSummary?: (url: string, text: string) => Promise<SummaryReply>;
  onCachedSummary?: (url: string, textSha256: string) => Promise<string | null>;
  onNextJoke?: () => Promise<Joke | null>;
  onListJokeSources?: () => Promise<JokeSource[]>;
}

/** Daily reminder switch: asks the browser for notifications, and saves the reminder settings. */
export interface ReminderHandlers {
  /** Asks for the notifications permission; true when granted, false when refused or unsupported. Called from the switch click. */
  requestNotifications: () => Promise<boolean>;
  /** Saves the settings to storage; rejects when the write fails. */
  save: (settings: ReminderSettings) => Promise<void>;
}

/** Actions of the settings pages that read the settings store, and the connection page's sign-out confirm. */
export interface SettingsPageHandlers {
  open(page: SettingsPage): Promise<void>;
  onRemoveSite(site: string): Promise<void>;
  /** Adds the active tab's site to the auto-scan list. */
  onAddSite(): Promise<void>;
  onToggleJokes(enabled: boolean): Promise<void>;
  onJokeInterval(hours: number): Promise<void>;
  onTheme(theme: ThemeChoice): Promise<void>;
  onSignOutOpen(): void;
  onSignOutCancel(): void;
  onSignOutConfirm(): Promise<void>;
  /** Change server and Disconnect on the Settings connection page. */
  onChangeServer(): void;
  onDisconnect(): void | Promise<void>;
  onBack(): void;
  /** Use and limits page saves; the page is inert without them. */
  usage?: UsageActions;
}
