import type { PanelOpenApi } from "./browser";
import type { ScriptingLike } from "./bridgeRegister";
import type { HighlightResult } from "./highlight";
import type { ServerSignIn } from "./backgroundBackend";
import type { IdentityArea } from "./oidcAuth";
import type { ModelhostEngine, ModelhostFailure, ModelhostFailureDetail, ModelhostOutput } from "./coreClient";
import type { ConceptMarkState, GoalIn, GoalListIn, PointIn, ReviewSortChoice, SourceIn, TrackIn, TrackPatch } from "./coreClientTypes";
import type { ExamModeResultIn } from "./coreClientExamMode";
import type { CheckIn, OutlineIn } from "./coreClientPath";
import type {
  StudyAssistantStartIn,
  StudyAssistantTurnIn,
  StudyDailyAnswerIn,
} from "./coreClientStudyFront";
import type { StudyCalibrationAnswerIn, StudyCalibrationStartIn, StudyExplainIn, StudyQuizAnswerIn } from "./coreClientStudy";
import type { StorageChangeSource } from "./examMode";
import type { ChunkBlock, ChunkTarget, ScanChunkState } from "./conceptScan";
import type { ScanStatePart } from "./scanStateStore";
import type { MiniQuizScope } from "./coreClientTracks";

/** Message the side panel sends to the page through the background script. */
export type ContentMessage =
  /** `explicit` marks a scan the user started (the card's Scan button); it lifts only the near_empty refusal. */
  | { type: "scan"; explicit?: boolean }
  | { type: "highlight"; results: HighlightResult[] }
  | { type: "clear" }
  | { type: "watch" }
  | { type: "unwatch" }
  /** How many changed parts of the watched page wait for the person's approval. */
  | { type: "rescan:waiting"; count: number }
  /** The concept was ignored or deleted: its marks and menu rows leave the page. */
  | { type: "mark:drop"; conceptId: number }
  /** The concept was unignored: its marks may show again. */
  | { type: "mark:allow"; conceptId: number };

/** Sent by the page to the background script after a DOM change while watched. */
export interface PageMutatedMessage {
  type: "page:mutated";
}

/** Sent by the top frame of a page when its content script starts; `url` is the page address. */
export interface PageReadyMessage {
  type: "page:ready";
  url: string;
}

/**
 * Sent by the page to the background while exam mode is on, once per changed question. Fire and
 * forget: the content side never reads a reply. `picked` is the index of the chosen choice, or null.
 */
export interface ExamReadingMessage {
  type: "examMode:reading";
  position: number;
  question: string;
  choices: string[];
  picked: number | null;
}

/**
 * Sent by the page to the background when no answer-detection rule read a question on it, while exam
 * mode is on. Fire and forget. `text` is the capped visible page text (examModePageText).
 */
export interface ExamPageTextMessage {
  type: "examMode:pageText";
  text: string;
}

/** Why a page cannot be scanned: not a web page, a PDF, an HTTP error page, or almost no text. */
export type PageRefusal = "browser_page" | "pdf" | "error_page" | "near_empty";

/**
 * Answer to `scan`: the page address and title, the page blocks (id and text only, no DOM references), and
 * `refusal` only when the page cannot be scanned.
 */
export interface ScanResponse {
  url: string;
  title: string;
  blocks: { id: string; text: string; heading?: string }[];
  refusal?: PageRefusal;
}

/** The active page's fields for a scan: its key (URL without fragment), full URL, title and capped text. */
export interface ScanPageInfo {
  pageKey: string;
  url: string;
  title: string;
  text: string;
  /** Blocks left out of `text` because they hold a secret. */
  secretBlocks: number;
  /** The part states of the page's scan, from the watched scan or the stored state; absent when none is known. */
  parts?: ScanStatePart[];
}

/** Minimal shape of the `chrome.runtime` messaging API used here. */
export interface RuntimeLike {
  onMessage: {
    addListener(listener: (message: unknown, sender: unknown, sendResponse: (response: unknown) => void) => boolean | void): void;
  };
  sendMessage(
    message: PageMutatedMessage | PageReadyMessage | ExamReadingMessage | ExamPageTextMessage | PanelMessage | ScanProgressMessage,
  ): Promise<unknown>;
  /** chrome.runtime.getURL: the URL of an extension page. Optional in tests that never open one. */
  getURL?(path: string): string;
}

/** Reply to a panel message: the result, or the error text; `status` and `code` are set when the core refused it (CoreHttpError). */
export type PanelReply = { ok: true; data?: unknown; cancelled?: true } | { ok: false; error: string; status?: number; code?: string; detail?: string };

/** A browser tab as the extension reads it: id, URL and title, each optional as in the browser's own type. */
export interface PanelTab {
  id?: number;
  url?: string;
  title?: string;
}

/** The session storage area: values live for the browser session and survive a suspended background page. */
export interface SessionArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

/** The part of `chrome` the background script uses; tests pass a fake with these members. */
export interface ChromeLike extends PanelOpenApi {
  /** chrome.identity, for the browser sign-in (OIDC). Optional in tests; absent means sign-in fails. */
  identity?: IdentityArea;
  action: {
    onClicked: { addListener(listener: (tab: { windowId?: number }) => void): void };
  };
  tabs: {
    query(query: { active?: boolean; currentWindow?: boolean }): Promise<{ id?: number; url?: string }[]>;
    sendMessage(tabId: number, message: ContentMessage | ScanProgressMessage): Promise<unknown>;
    /** The fallback panel tab (panelFallback): read, focus and create tabs. Optional in tests that never open one. */
    get?(tabId: number): Promise<PanelTab>;
    update?(tabId: number, properties: { active: boolean }): Promise<unknown>;
    create(properties: { url: string; windowId?: number }): Promise<PanelTab | undefined>;
    onUpdated: {
      addListener(listener: (tabId: number, changes: { url?: string; status?: string }, tab: { url?: string }) => void): void;
    };
  };
  runtime: RuntimeLike;
  scripting: ScriptingLike;
  /** Storage change events: the exam-mode flag follows other tabs through them. Optional in tests. */
  storage?: { onChanged: StorageChangeSource; session?: SessionArea };
}

/** Review state of one concept: known, learning or new. */
export type ReviewState = "known" | "learning" | "new";

/** One concept on the review screen; `state` is null when the core abstains and no mark exists. */
export interface ReviewRow {
  conceptId: number;
  label: string;
  state: ReviewState | null;
  evidence: string;
  /** Area the concept belongs to; rows without one go to a shared group. */
  area?: string;
  /** True when the concept is on the scanned page ("Only this page"). */
  onPage?: boolean;
}

/** Where a course is in its build: waiting, being built, ready to open, or failed (`error` says why). */
export type CourseState = "queued" | "running" | "ready" | "failed";

/** A course in the Courses list: its id, title, version, build state and, when the core sends it, its creation time. */
export interface CourseLink {
  id: number;
  title: string;
  version: number;
  state: CourseState;
  /** Core error text of a failed course; null or absent when the course did not fail. */
  error?: string | null;
  /** Core creation time of the course; the Courses tab sorts by it as added. */
  created_at?: string;
  /** Concepts the course covers; the exam result looks up the course that covers a wrong concept. */
  concept_ids?: number[];
  /** Course kind from the core: `path` for a goal's path, otherwise a plain course. */
  kind?: string | undefined;
}

/** The Courses list: the ready courses, the course limit and the count against it. */
export interface CourseList {
  items: CourseLink[];
  limit: number;
  total: number;
}

/** One local model host action from the panel: start, measure, status, or choose the engine. */
export type ModelhostRequest =
  | { action: "start" | "measure" | "status" }
  | { action: "use"; engine: ModelhostEngine };

/** Finished output of a modelhost job, its failure, or "pending" when the PC worker has not answered in time. */
export type ModelhostResult = ModelhostOutput | ModelhostFailure | "pending";

/** Data of the `panel:scanCancel` reply: the ids of the scan runs the cancel stopped, absent when none reported. */
export interface ScanCancelData {
  readonly scanIds: ReadonlyArray<string>;
}

/** Progress of one scan chunk, sent by the background to the extension pages while a scan runs. */
export interface ScanProgressMessage {
  type: "scan:progress";
  chunkId: number;
  state: ScanChunkState;
  index: number;
  total: number;
  /** Id of the scan run the event belongs to: a stopped scan's late events differ from a new scan's start. */
  scanId?: string | undefined;
  /** 1-based place of the chunk among the chunks the scan extracts; absent on a skipped chunk. */
  position?: number | undefined;
  provider?: string | undefined;
  model?: string | undefined;
  /** Failure code the core stored for a failed chunk; absent when the job stored none. */
  failedCode?: string | undefined;
  /** Per-provider outcomes the core stored for a failed chunk. */
  failedDetail?: ModelhostFailureDetail[] | undefined;
  /** Topic of a done chunk, with its blocks: the panel shows these rows while the scan runs. */
  target?: ChunkTarget | undefined;
  blocks?: ChunkBlock[] | undefined;
}

/** True when `message` is a scan progress event the background broadcasts to the extension pages. */
export function isScanProgressMessage(message: unknown): message is ScanProgressMessage {
  if (typeof message !== "object" || message === null) return false;
  return (message as { type?: unknown }).type === "scan:progress";
}

/** Chunk states a scan ends with: no further event comes for such a chunk. */
export const FINAL_CHUNK_STATES: readonly ScanChunkState[] = ["done", "failed", "skipped"];

/**
 * True when the planned chunk states (one per chunk seen, skipped ones not counted: `total` excludes them) cover all
 * `total` chunks and every one is final: the scan ended.
 */
export function scanEnded(chunkStates: readonly ScanChunkState[], total: number): boolean {
  const planned = chunkStates.filter((state) => state !== "skipped");
  return planned.length === total && planned.every((state) => FINAL_CHUNK_STATES.includes(state));
}

/**
 * True when a waiting event begins a new scan. A scan sends one waiting event per planned chunk before any
 * extraction, and its first chunk need not be chunk 0. So a waiting event starts a new scan when `known` (chunk id
 * to state, of the scan the reader holds) is empty, already has its chunk id, or already lists `total` planned
 * (non-skipped) chunks: the planning burst of the held scan is complete. A held scan that is not full (a planning
 * burst still arriving) keeps its waiting chunks.
 */
export function startsScan(
  event: { chunkId: number; state: ScanChunkState },
  known: ReadonlyMap<number, ScanChunkState>,
  total: number,
): boolean {
  if (event.state !== "waiting") return false;
  if (known.size === 0 || known.has(event.chunkId)) return true;
  const planned = [...known.values()].filter((state) => state !== "skipped");
  return planned.length >= total;
}

/** Messages the side panel page sends to the background script. */
export type PanelMessage =
  | { type: "panel:signIn"; input: ServerSignIn }
  | { type: "panel:disconnect" }
  | { type: "panel:scan" }
  | { type: "panel:scanConcepts" }
  | { type: "panel:scanChangedParts" }
  | { type: "panel:scanCancel" }
  | { type: "panel:addCurrentSite"; origin: string }
  | { type: "panel:pagePick" }
  | { type: "panel:scanPage" }
  | { type: "panel:scanRetryChunk"; chunkId: number }
  | { type: "panel:chooseConcept"; topicId: number; word: string; conceptId: number }
  | { type: "panel:reassignConcept"; topicId: number; word: string; fromConceptId: number; toConceptId: number }
  | { type: "panel:undoConceptMerge"; mergeId: number }
  | { type: "panel:topicOverview"; topicId: number }
  | { type: "panel:storedScan"; url: string }
  | { type: "panel:known"; topicId: number }
  | { type: "panel:review"; choice?: ReviewSortChoice }
  | { type: "panel:setConcept"; conceptId: number; state: ConceptMarkState }
  | { type: "panel:pending" }
  | { type: "panel:flush" }
  | { type: "panel:courses" }
  | { type: "panel:openCourse"; courseId: number }
  | { type: "panel:deleteCourse"; courseId: number }
  | { type: "panel:createCourse"; title: string; listId?: number }
  | { type: "panel:regenerateCourse"; courseId: number }
  | { type: "panel:courseConcepts"; courseId: number }
  | { type: "panel:planPath"; trackId: number; goalId: number }
  | { type: "panel:path"; courseId: number }
  | { type: "panel:saveOutline"; courseId: number; input: OutlineIn }
  | { type: "panel:startPath"; courseId: number }
  | { type: "panel:openLesson"; courseId: number; lessonId: number }
  | { type: "panel:answerCheck"; courseId: number; lessonId: number; input: CheckIn }
  | { type: "panel:modelhost"; request: ModelhostRequest }
  | { type: "panel:tracks"; limit?: number; beforeId?: number }
  | { type: "panel:getTrack"; trackId: number }
  | { type: "panel:createTrack"; input: TrackIn }
  | { type: "panel:patchTrack"; trackId: number; patch: TrackPatch }
  | { type: "panel:deleteTrack"; trackId: number }
  | { type: "panel:readTrackSource"; trackId: number; body: string }
  | { type: "panel:goals"; trackId: number }
  | { type: "panel:createGoal"; trackId: number; input: GoalIn }
  | { type: "panel:setGoalDeadline"; trackId: number; goalId: number; deadline: string | null }
  | { type: "panel:trackGoals"; trackIds: number[] }
  | { type: "panel:goalSources"; trackId: number; goalId: number }
  | { type: "panel:addGoalSource"; trackId: number; goalId: number; input: SourceIn }
  | { type: "panel:createGoalList"; trackId: number; goalId: number; input: GoalListIn }
  | { type: "panel:addDecisionPoint"; trackId: number; input: PointIn }
  | { type: "panel:addQuizSource"; url: string }
  | { type: "panel:miniQuiz"; scope?: MiniQuizScope }
  | { type: "panel:miniQuizAnswer"; questionId: number; choice: number }
  | { type: "panel:studyDaily" }
  | { type: "panel:studyDailyAnswer"; pointId: number; input: StudyDailyAnswerIn }
  | { type: "panel:studyAssistantStart"; input: StudyAssistantStartIn }
  | { type: "panel:studyAssistantTurn"; conversationId: number; input: StudyAssistantTurnIn }
  | { type: "panel:studyAssistantRead"; conversationId: number }
  | { type: "panel:studyQuizAnswer"; quizId: number; pos: number; input: StudyQuizAnswerIn }
  | { type: "panel:studyQuiz"; quizId: number }
  | { type: "panel:studyGrade"; jobId: number }
  | { type: "panel:studyAsk"; jobId: number }
  | { type: "panel:studyExplainBack"; input: StudyExplainIn }
  | { type: "panel:studyExplainResult"; jobId: number }
  | { type: "panel:graphConcept"; conceptId: number }
  | { type: "panel:studyCalibrationStart"; input: StudyCalibrationStartIn }
  | { type: "panel:studyCalibrationAnswer"; runId: number; input: StudyCalibrationAnswerIn }
  | { type: "panel:importExamResult"; payload: string }
  | { type: "panel:confirmExamResult"; resultId: number; conceptIds: number[] }
  | { type: "panel:dismissExamResult"; resultId: number }
  | { type: "panel:examMode:start"; siteHost?: string }
  | { type: "panel:examMode:end" }
  | { type: "panel:examMode:state" }
  | { type: "panel:examMode:saveResult"; input: ExamModeResultIn }
  | { type: "panel:examMode:proposals" }
  | { type: "panel:examMode:proposalsWhy" }
  | { type: "panel:examMode:confirm"; key: string; topicId?: number }
  | { type: "panel:examMode:dismiss"; key: string }
  | { type: "panel:examMode:importStart"; text: string }
  | { type: "panel:examMode:importPreview"; ticket: number }
  | { type: "panel:examMode:importConfirm"; ticket: number; positions: number[] }
  | { type: "panel:ignored" }
  | { type: "panel:cloudUsage" }
  | { type: "panel:monthUsage" }
  | { type: "panel:ignoreConcept"; conceptId: number }
  | { type: "panel:imageAction"; label: string }
  | { type: "panel:deleteConcept"; conceptId: number }
  | { type: "panel:unignoreConcept"; conceptId: number }
  | { type: "panel:markConceptViewed"; conceptId: number }
  | { type: "panel:listConceptAliases"; conceptId: number }
  | { type: "panel:addConceptAlias"; conceptId: number; alias: string }
  | { type: "panel:requestSummary"; url: string; text: string }
  | { type: "panel:cachedSummary"; url: string; textSha256: string }
  | { type: "panel:nextJoke" }
  | { type: "panel:listJokeSources" }
  | { type: "panel:lists" }
  | { type: "panel:createList"; name: string }
  | { type: "panel:listItems"; listId: number }
  | { type: "panel:addToList"; listName: string; conceptIds: number[] }
  | { type: "panel:removeListItem"; listId: number; conceptId: number }
  | { type: "panel:deleteList"; listId: number }
  | { type: "panel:renameList"; listId: number; name: string };
