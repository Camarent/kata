import type { ConceptMarkState, ModelhostFailure, TopicOverview } from "./coreClient";
import type { ReviewSortChoice } from "./coreClientTypes";
import type { GraphConceptOut } from "./coreClientGraph";
import type { MiniQuizAnswerOut, MiniQuizScope } from "./coreClientTracks";
import type { StudyAskOut, StudyGradeOut, StudyQuizOut } from "./coreClientStudy";
import type {
  ExamImportPreviewBody,
  ExamImportTicket,
  ExamModeProposal,
  ExamModeProposalDecision,
  ExamModeProposalsWhy,
  ExamModeResultIn,
  ExamModeSignalIn,
  ExamModeSignalOutcome,
} from "./coreClientExamMode";
import type { ExamSessionReply } from "./examMode";
import type {
  StudyAssistantStartIn,
  StudyAssistantTurnIn,
  StudyConversationOut,
  StudyDailyAnswerIn,
  StudyDailyAnswerOut,
  StudyDailyOut,
} from "./coreClientStudyFront";
import type { StudyCalibrationAnswerIn, StudyCalibrationOut, StudyCalibrationStartIn, StudyExplainIn, StudyExplainQueuedOut, StudyExplainResultOut, StudyQuizAnswerIn, StudyQuizAnswerOut } from "./coreClientStudy";
import type { AddonModelUsage } from "./coreClientUsage";
import type { DecisionPoint, ExamResult, ConceptAlias, Goal, GoalIn, GoalList, GoalListIn, GoalSource, IgnoredConcept, Joke, JokeSource, ListItem, MiniQuestion, NamedList, PointIn, SourceIn, SummaryReply, Track, TrackIn, TrackPage, TrackPatch } from "./coreClientTypes";
import type { ConceptScanError, ConceptScanResult, ScanChunkEvent } from "./conceptScan";
import type { ScanPageResult } from "./backgroundRescan";
import type { FlushResult, MarkOutcome } from "./offlineQueue";
import type { ProgressBridge } from "./progressBridge";
import type { ScanResult } from "./scanSession";
import type { CourseList, ModelhostRequest, ModelhostResult, PageRefusal, ReviewRow, ScanPageInfo } from "./messages";
import type { CourseConcept } from "./coreClientCourses";
import type { CheckAnswerOut, CheckIn, OutlineIn, PathOut } from "./coreClientPath";
import type { TrackTreeInput } from "./trackTree";

/**
 * Sign-in values from the panel: the typed server URL. The URL is optional in the type until the
 * side panel sends it; an absent URL is refused as empty.
 */
export interface ServerSignIn {
  baseUrl?: string;
}

/** The active page picked for the add-source screen, or the refusal code when the page cannot be read. */
export type PagePick = { url: string; text: string; secretBlocks: number } | { refusal: PageRefusal };

/** A page summary: the done answer, or a failure in the ModelhostFailure shape with the reason the core or the request gave. */
export type SummaryAnswer = Extract<SummaryReply, { status: "done" }> | ModelhostFailure;

/** Business logic behind the side panel; each call talks to the core. */
export interface Backend {
  /** Checks the server, signs in through the browser and saves the session; the bridge follows the new origin. */
  signIn(input: ServerSignIn): Promise<void>;
  /** Clears the session and the bridge; the offline mark queue is kept. */
  disconnect(): Promise<void>;
  scan(): Promise<ScanResult[]>;
  /** Concept scan of the active page; starts the rescan of that page when it succeeds. `signal` stops it early. */
  scanConcepts(signal?: AbortSignal): Promise<ConceptScanResult | ConceptScanError>;
  /** Sends the changed parts of the watched page that wait for approval; answers the merged page. `signal` stops it. */
  scanChangedParts(signal?: AbortSignal): Promise<ConceptScanResult | ConceptScanError>;
  /** Runs one chunk of the last concept scan again; its events are reported as the scan's are. */
  retryScanChunk(chunkId: number, signal?: AbortSignal): Promise<ScanChunkEvent | ConceptScanError>;
  /** Remembers the concept the caller picked for a written word in a topic. */
  chooseConcept(topicId: number, word: string, conceptId: number): Promise<void>;
  /** Moves a written word from one concept to another and teaches the alias. */
  reassignConcept(topicId: number, word: string, fromConceptId: number, toConceptId: number): Promise<void>;
  /** Undoes one concept merge by its merge id. */
  undoConceptMerge(mergeId: number): Promise<void>;
  /** Whether the page of `url` has a stored scan: the watched result, else the core's classification or graph. */
  storedScan(url: string): Promise<boolean>;
  /** Concept counts and concept list of one topic. */
  topicOverview(topicId: number): Promise<TopicOverview>;
  /** The top frame of a tab's page started: restores the marks of a scanned page on the tab (no job, no scan). */
  pageReady(tabId: number, url: string): Promise<void>;
  /** A watched page changed in the DOM: restarts the rescan debounce for that tab. */
  pageMutated(tabId: number): void;
  /** A tab navigated: the rescan of that tab stops. */
  tabNavigated(tabId: number, url?: string): void;
  /** A page finished loading: scans it when its origin is in the auto-scan list. Nothing else is scanned. */
  autoScanPage(tabId: number, url: string): Promise<ScanPageResult | ConceptScanError | undefined>;
  /** Adds the web origin the panel was granted to the auto-scan list; refuses a value that is not a web origin. */
  addCurrentSite(origin: string): Promise<void>;
  /** Text of the active page for the add-source screen: its blocks joined, the url without query or fragment. */
  pagePick(): Promise<PagePick>;
  /** The active page's key, URL, title, capped text and secret-block count, for the panel's scan and stored-graph loads. */
  scanPage(): Promise<ScanPageInfo>;
  markKnown(topicId: number): Promise<MarkOutcome>;
  flush(): Promise<FlushResult | null>;
  review(choice?: ReviewSortChoice): Promise<ReviewRow[]>;
  /** Sets one concept mark; offline it is queued (see OfflineQueue), not an error. */
  setConcept(conceptId: number, state: ConceptMarkState): Promise<void>;
  /** Marks waiting in the offline queue; the panel shows them in its connection indicator. */
  pendingCount(): Promise<number>;
  /** The caller's ready courses (id and title only) with the course limit and total count. */
  courses(): Promise<CourseList>;
  /** Opens a ready course in a new tab; the URL must stay on the core origin. */
  openCourse(courseId: number): Promise<void>;
  /** Deletes a course; a course already gone (404) counts as deleted. */
  deleteCourse(courseId: number): Promise<void>;
  /** Queues a new course with the given title; a refusal from the core rejects with CoreHttpError. */
  createCourse(title: string, listId?: number): Promise<void>;
  regenerateCourse(courseId: number): Promise<void>;
  /** The concepts of a course (carried, then dropped; no added, no missing) for the course detail. */
  courseConcepts(courseId: number): Promise<CourseConcept[]>;
  /** Plans the path of a goal, or answers the one it already has (the course of kind path). */
  planPath(trackId: number, goalId: number): Promise<PathOut>;
  /** The path of a course: its lessons, the next lesson and the publish state. */
  getPath(courseId: number): Promise<PathOut>;
  /** Replaces the lessons of a path with the outline; answers the path. */
  saveOutline(courseId: number, outline: OutlineIn): Promise<PathOut>;
  /** Starts the path; answers it with the first lesson not done. */
  startPath(courseId: number): Promise<PathOut>;
  /** Opens one lesson of the path; answers the path. */
  openLesson(courseId: number, lessonId: number): Promise<PathOut>;
  /** Answers one lesson check question; answers the result with the path. */
  answerCheck(courseId: number, lessonId: number, input: CheckIn): Promise<CheckAnswerOut>;
  /** One page of the caller's tracks, newest first; `beforeId` asks for the page before that track. */
  tracks(opts: { limit?: number; beforeId?: number }): Promise<TrackPage>;
  getTrack(trackId: number): Promise<Track>;
  createTrack(input: TrackIn): Promise<Track>;
  patchTrack(trackId: number, patch: TrackPatch): Promise<Track>;
  deleteTrack(trackId: number): Promise<void>;
  /** Reads one page source for a track and returns its rows as tree input; nothing joins the track. */
  readTrackSource(trackId: number, body: string): Promise<TrackTreeInput[]>;
  /** The goals of a track, with progress and pace. */
  goals(trackId: number): Promise<Goal[]>;
  createGoal(trackId: number, input: GoalIn): Promise<Goal>;
  /** Sets the date of a goal, or clears it with null. */
  setGoalDeadline(trackId: number, goalId: number, deadline: string | null): Promise<Goal>;
  /** The goals of many tracks in one request, keyed by track id. */
  trackGoals(trackIds: number[]): Promise<Record<number, Goal[]>>;
  goalSources(trackId: number, goalId: number): Promise<GoalSource[]>;
  addGoalSource(trackId: number, goalId: number, input: SourceIn): Promise<GoalSource>;
  createGoalList(trackId: number, goalId: number, input: GoalListIn): Promise<GoalList>;
  addDecisionPoint(trackId: number, input: PointIn): Promise<DecisionPoint>;
  /** Queues a quiz source from a URL; returns the job id. */
  addQuizSource(url: string): Promise<number>;
  /** Up to five cached mini quiz questions, scoped to one page or track when a scope is given. */
  miniQuiz(scope?: MiniQuizScope): Promise<MiniQuestion[]>;
  /** Checks one mini quiz choice; returns whether it is right and the concept's new state. */
  miniQuizAnswer(questionId: number, choice: number): Promise<MiniQuizAnswerOut>;
  /** Today's daily session items. */
  studyDaily(): Promise<StudyDailyOut>;
  /** Answers one daily item by its point; returns the grade and the point quote. */
  studyDailyAnswer(pointId: number, input: StudyDailyAnswerIn): Promise<StudyDailyAnswerOut>;
  /** Starts a study assistant conversation for the page; returns it with its turns. */
  studyAssistantStart(input: StudyAssistantStartIn): Promise<StudyConversationOut>;
  /** Posts one turn to an assistant conversation; returns the conversation with its turns. */
  studyAssistantTurn(conversationId: number, input: StudyAssistantTurnIn): Promise<StudyConversationOut>;
  /** Reads one assistant conversation with its turns; Ask kata polls it until the answer turn shows. */
  studyAssistantRead(conversationId: number): Promise<StudyConversationOut>;
  /** Grades one quiz item answer; returns the verdict and the point quote. */
  studyQuizAnswer(quizId: number, pos: number, input: StudyQuizAnswerIn): Promise<StudyQuizAnswerOut>;
  /** One study quiz with its items. */
  studyQuiz(quizId: number): Promise<StudyQuizOut>;
  /** Reads the grade of one grade ask: pending, graded with its verdict, or failed. */
  studyGrade(jobId: number): Promise<StudyGradeOut>;
  /** Reads the status of one ask job: pending, answered or failed (`GET /v1/study/asks/{job_id}`). */
  studyAsk(jobId: number): Promise<StudyAskOut>;
  /** Queues an explain-back check of the explanation; returns the job to poll. */
  studyExplainBack(input: StudyExplainIn): Promise<StudyExplainQueuedOut>;
  /** Reads one explain-back job: pending until the core has checked the explanation. */
  studyExplainResult(jobId: number): Promise<StudyExplainResultOut>;
  graphConcept(conceptId: number): Promise<GraphConceptOut>;
  /** Starts a calibration run on one concept. */
  studyCalibrationStart(input: StudyCalibrationStartIn): Promise<StudyCalibrationOut>;
  /** Records the answer to the probe of a calibration run. */
  studyCalibrationAnswer(runId: number, input: StudyCalibrationAnswerIn): Promise<StudyCalibrationOut>;
  /** Stores an exam result JSON as pending; changes no mark. */
  importExamResult(payload: string): Promise<ExamResult>;
  confirmExamResult(resultId: number, conceptIds: number[]): Promise<ExamResult>;
  dismissExamResult(resultId: number): Promise<ExamResult>;
  /** Starts (or resumes) the caller's exam session and turns exam mode on. */
  examModeStart(siteHost?: string): Promise<void>;
  /** Ends the exam session and turns exam mode off; a session the core already ended counts as ended. */
  examModeEnd(): Promise<void>;
  /** The exam-mode flag, or null when off; an idle-expired flag is cleared and its session ended. */
  examModeState(): Promise<ExamSessionReply | null>;
  examModeSaveResult(input: ExamModeResultIn): Promise<void>;
  examModeProposals(): Promise<ExamModeProposal[]>;
  /** Why the exam session has no proposals; `reason` is null when it has some. */
  examModeProposalsWhy(): Promise<ExamModeProposalsWhy>;
  /** Confirms a topic proposal; `topicId` is needed for a name proposal. */
  examModeConfirm(key: string, topicId?: number): Promise<ExamModeProposalDecision>;
  examModeDismiss(key: string): Promise<ExamModeProposalDecision>;
  /** Posts one captured question to the exam session `sessionId`; the status only is read back. */
  examModeSignal(sessionId: number, signal: ExamModeSignalIn): Promise<ExamModeSignalOutcome>;
  /** Posts one page text (no rule read it) to the exam session `sessionId`; the status only is read back. */
  examModePage(sessionId: number, text: string): Promise<{ status: number }>;
  /** Sends an exam file's text for parsing; returns the ticket to poll for the preview. */
  examModeImportStart(text: string): Promise<ExamImportTicket>;
  /** One poll of the preview: status 202 while pending, 200 with the preview body when ready. */
  examModeImportPreview(ticket: number): Promise<{ status: number; body?: ExamImportPreviewBody }>;
  /** Saves the kept question positions of a previewed import; nothing is saved before this call. */
  examModeImportConfirm(ticket: number, positions: number[]): Promise<{ session_id: number }>;
  /** Concepts the caller ignores, for the ignored list. */
  ignored(): Promise<IgnoredConcept[]>;
  /** Today's add-on token rows per model, for the cloud key page. */
  addonUsage(): Promise<AddonModelUsage[]>;
  /** This month's add-on token rows per model (UTC month), for the month use of the panel. */
  monthUsage(): Promise<AddonModelUsage[]>;
  ignoreConcept(conceptId: number): Promise<void>;
  /** Hard-delete a concept of the caller, from the block menu. */
  deleteConcept(conceptId: number): Promise<void>;
  unignoreConcept(conceptId: number): Promise<void>;
  /** Stamps the last-viewed time of a concept. */
  markConceptViewed(conceptId: number): Promise<void>;
  /** Shared and own aliases of a concept. */
  listConceptAliases(conceptId: number): Promise<ConceptAlias[]>;
  /** Adds a private alias to a concept; refuses an alias that exists. */
  addConceptAlias(conceptId: number, alias: string): Promise<ConceptAlias>;
  /** The caller's named lists, for the list picker. */
  listNamedLists(): Promise<NamedList[]>;
  /** Creates an empty named list; a refusal from the core rejects with CoreHttpError (409 duplicate, 422 blank). */
  createNamedList(name: string): Promise<NamedList>;
  /** The visible concepts of one list in label order; a refusal from the core rejects with CoreHttpError (404 not owned). */
  listListItems(listId: number): Promise<ListItem[]>;
  removeConceptFromList(listId: number, conceptId: number): Promise<void>;
  deleteNamedList(listId: number): Promise<void>;
  renameNamedList(listId: number, name: string): Promise<NamedList>;
  /** Adds concepts to the list called `listName`; returns how many were added. */
  addToList(listName: string, conceptIds: number[]): Promise<number>;
  /** Summary of a page: the done summary, or a failure; a queued job is polled to its end here. */
  requestSummary(url: string, text: string): Promise<SummaryAnswer>;
  /** The cached summary of a page text, or null when none is cached. */
  cachedSummary(url: string, textSha256: string): Promise<string | null>;
  /** The next cached joke, or null when jokes are off or none is cached. */
  nextJoke(): Promise<Joke | null>;
  /** The enabled joke sources, in list order. */
  listJokeSources(): Promise<JokeSource[]>;
  /** Queues a modelhost job and waits up to MAX_WAIT_MS; "pending" when the worker has not answered by then. */
  modelhost(request: ModelhostRequest): Promise<ModelhostResult>;
  /** Whole-document progress load and save for the course pages (see bridge.ts). */
  progress: ProgressBridge;
}
