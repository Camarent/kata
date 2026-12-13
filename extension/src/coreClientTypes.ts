/** Types of the kata core answers: marks, concept scan, course list. Type-only, no runtime code. */

/** One row of `GET /marks`. */
export interface MarkRow {
  topic_id: number;
  category: string;
  topic: string;
  status: string;
}

/** One concept mark of `GET /concepts/marks`. */
export interface ConceptMark {
  concept_id: number;
  label: string;
  state: "known" | "learning" | "new";
  evidence: string;
  created_at: string;
  updated_at: string;
}

/** A topic the core offers for a page (`candidates` of a classification). */
export interface ScanTopicCandidate {
  topicId: number;
  area: string;
  topic: string;
}

/** One chunk of a page as the classifier sees it: its index in the page and the first characters of its text. */
export interface ScanChunkHead {
  id: number;
  head: string;
}

/** Classification of a page: the topic it belongs to, or `candidates` to choose from. */
export interface ScanClassification {
  /** Area of the topic; the extract job needs it. Absent in replies from an older core (then undefined). */
  areaId?: number;
  topicId: number;
  area: string;
  topic: string;
  candidates: ScanTopicCandidate[];
}

/** Candidate concept a written word may mean (`candidates` of a scan concept item). */
export interface ScanConceptCandidate {
  conceptId: number;
  label: string;
}

/** One word the concept scan found in a block; `conceptId` is null when no concept matched. */
export interface ScanConceptItem {
  word: string;
  conceptId: number | null;
  label: string;
  definition: string;
  state: ConceptMark["state"];
  candidates: ScanConceptCandidate[];
  /** Earlier merges that taught this word's alias; absent on replies from a core that predates merges. */
  alsoKnownAs?: { mergeId: number; label: string }[];
}

/**
 * Output of a `scan.extract` job for one block; `blockId` is the integer id the request sent for it.
 * `skipped` is set when the block had nothing to teach.
 */
export interface ScanBlockOutput {
  blockId: number;
  skipped?: boolean;
  concepts: ScanConceptItem[];
}

/**
 * Input of `scanExtract`: the page and topic, and the blocks to extract concepts from.
 * Each block has an integer `id` (its index in the page) and `blockHash` (its content hash, for the per-block memory).
 */
export interface ScanExtractInput {
  areaId: number;
  topicId: number;
  pageKey: string;
  blocks: { id: number; text: string; blockHash: string }[];
  area: string;
  topic: string;
  known: string[];
}

/** Concept counts and concept list of one topic (`GET /scan/overview`). */
export interface TopicOverview {
  topicId: number;
  area: string;
  topic: string;
  counts: { new: number; learning: number; known: number };
  concepts: { conceptId: number; label: string; state: ConceptMark["state"] }[];
}

/** One answer of `POST /lesson-check`. `state` is "abstain" when the core has no evidence. */
export interface LessonCheckResult {
  concept_id: number;
  label: string;
  state: "known" | "learning" | "abstain";
  source: string;
  evidence: string;
}

/** A course progress document: item id to {ok, bad} counts (the core checks the shape). */
export type ProgressDoc = Record<string, unknown>;

/** One course of `GET /v1/courses`. */
export interface CourseSummary {
  id: number;
  title: string;
  status: string;
  concept_ids: number[];
  /** Course version; a regenerated course is version 2 or higher. */
  version: number;
  error: string | null;
  /** Learn-platform build state: draft, queued, building, ready or failed. */
  publish_state: string;
  /** The learn course URL; null until publish_state is `ready`. */
  open_url: string | null;
  created_at: string;
  updated_at: string;
}

/** `GET /v1/courses` with the caller's limit and total course count. */
export interface CourseListMeta {
  items: CourseSummary[];
  limit: number;
  total: number;
}

/** Answer of `POST /v1/courses` (HTTP 202): the new course and the job building it. */
export type CourseAccepted = CourseSummary & { job_id: number };

/** Review filters shared by `GET /v1/review/tree` and `GET /v1/review/concepts`. `ids` is the "Only this page" set. */
export interface ReviewFilter {
  q?: string;
  states?: ConceptMark["state"][];
  ids?: number[];
}

/** Sort of the review concept list (`GET /v1/review/concepts`). */
export type ReviewSort = "name" | "added" | "viewed" | "relevance";

/** Sort order of the review concept list. */
export type ReviewOrder = "asc" | "desc";

/** Sort key and order of the review list; the panel sends it with each review load. */
export interface ReviewSortChoice {
  sort: ReviewSort;
  order: ReviewOrder;
}

/** Review list sort before the owner picks one: name, ascending. */
export const DEFAULT_REVIEW_SORT: ReviewSortChoice = { sort: "name", order: "asc" };

/** New, learning and known counts of a review tree node. */
export interface ReviewCounts {
  new: number;
  learning: number;
  known: number;
}

/** One topic of `GET /v1/review/tree`. */
export interface ReviewTopic {
  topicId: number;
  topic: string;
  counts: ReviewCounts;
}

/** One area of `GET /v1/review/tree`. */
export interface ReviewArea {
  area: string;
  counts: ReviewCounts;
  topics: ReviewTopic[];
}

/** Input of `reviewConcepts`: the shared filters plus the list sort. */
export interface ReviewConceptFilter extends ReviewFilter {
  sort?: ReviewSort;
  order?: ReviewOrder;
}

/** One concept of `GET /v1/review/concepts`. Dates are ISO strings; `last_viewed_at` is null when never viewed. */
export interface ReviewConcept {
  concept_id: number;
  label: string;
  state: string;
  added_at: string;
  last_viewed_at: string | null;
  relevance: number;
}

/** Sort fields of `GET /concepts/sorted`. */
export type ConceptSortField = "name" | "added" | "viewed" | "relevance";

/** Sort order of `GET /concepts/sorted`. */
export type ConceptSortOrder = "asc" | "desc";

/** One concept of `GET /concepts/sorted`: the caller's visible concepts that are not ignored. */
export interface ConceptListRow {
  concept_id: number;
  label: string;
  state: string;
  added_at: string;
  last_viewed_at: string | null;
  relevance: number;
}

/** Derived state of a block of concepts (`POST /concepts/block-state`). */
export type BlockState = "new" | "learning" | "known" | "mixed";

/** One ignored concept of `GET /concepts/ignored`. */
export interface IgnoredConcept {
  concept_id: number;
  label: string;
}

/** One named list of the caller (`GET /v1/lists`): its id, its name and how many concepts it holds. */
export interface NamedList {
  id: number;
  name: string;
  item_count: number;
}

/** One concept on a list (`GET /v1/lists/{id}/items`): its label and the topic it sits under. */
export interface ListItem {
  concept_id: number;
  label: string;
  topic_label: string;
}

/** One alias of a concept (`GET`/`POST /concepts/{id}/aliases`); `private` when the caller owns it. */
export interface ConceptAlias {
  id: number;
  concept_id: number;
  alias: string;
  private: boolean;
}

/** Answer of `POST /summary`: a cached summary (200), or a queued job id (202). */
export type SummaryReply = { status: "done"; summary: string } | { id: number };

/** One joke of `GET /jokes/next`, with its source attribution and licence. */
export interface Joke {
  text: string;
  source_id: string;
  attribution: string;
  licence_name: string;
  licence_url: string;
}

/** One enabled joke source of `GET /jokes/sources`. */
export interface JokeSource {
  id: string;
  attribution: string;
  licence_name: string;
  licence_url: string;
}

/** One step of a track's plan (`ItemOut` in docs/openapi.json). */
export interface TrackItem {
  position: number;
  label: string;
  action: string;
  minutes: number;
  module_id: number | null;
}

/** A learning track (`TrackOut`). `status` is "active", "paused" or "dropped". */
export interface Track {
  id: number;
  name: string;
  deadline: string;
  priority: number;
  status: string;
  items: TrackItem[];
  created_at: string;
  updated_at: string;
}

/** One page of `GET /v1/tracks`; `next_before_id` is null on the last page. */
export interface TrackPage {
  items: Track[];
  next_before_id: number | null;
}

/** Body of `POST /v1/tracks` (`TrackIn`). */
export interface TrackIn {
  name: string;
  deadline: string;
  priority?: number;
  items?: TrackItem[];
}

/** Body of `PATCH /v1/tracks/{id}` (`TrackPatch`): only the sent fields change. */
export interface TrackPatch {
  name?: string | null;
  deadline?: string | null;
  priority?: number | null;
  items?: TrackItem[] | null;
  status?: string | null;
}

/** A goal on a track (`GoalOut`). `pace` is "slow", "ok", "fast" or "no_deadline". */
export interface Goal {
  id: number;
  track_id: number;
  name: string;
  deadline: string | null;
  created_at: string;
  known: number;
  total: number;
  progress: number;
  velocity_per_day: number;
  pace: "slow" | "ok" | "fast" | "no_deadline";
  projected_finish: string | null;
}

/** A text source added to a goal (`SourceOut`). */
export interface GoalSource {
  id: number;
  goal_id: number;
  kind: string;
  label: string;
  body: string;
  added_at: string;
}

/** Body of `POST /v1/tracks/{id}/goals/{goal_id}/sources` (`SourceIn`). `concept_ids` links the source to concepts. */
export interface SourceIn {
  kind: "text" | "file" | "page";
  label: string;
  body: string;
  concept_ids?: number[];
}

/** A list made from a goal's missing concepts (`GoalListOut`). */
export interface GoalList {
  id: number;
  name: string;
  item_count: number;
}

/** Body of `POST /v1/tracks/{id}/goals` (`GoalIn`). `deadline` is a date string or null. */
export interface GoalIn {
  name: string;
  deadline?: string | null;
}

/** Body of `POST /v1/tracks/{id}/goals/{goal_id}/list` (`ListIn`). */
export interface GoalListIn {
  name: string;
}

/** Body of `POST /v1/tracks/{id}/decision-points` (`PointIn`). */
export interface PointIn {
  after_position: number;
  due_on: string;
}

/** A decision point of a track (`PointOut`). `choice` is null until decided. */
export interface DecisionPoint {
  id: number;
  track_id: number;
  after_position: number;
  due_on: string;
  status: string;
  choice: string | null;
  target_track_id: number | null;
  decided_at: string | null;
  created_at: string;
}

/** Reply of `POST /quiz/sources` (202): the id of the queued job. */
export interface EnqueueResponse {
  id: number;
}

/** One row of `GET /quiz/sources`: a host the caller trusts or has requested (status "trusted" or "pending"). */
export interface AllowedSource {
  id: number;
  host: string;
  tier: number;
  status: string;
}

/** One item of `GET /quiz/mini` (no answer index): the question, its choices and the source link. */
export interface MiniQuestion {
  id: number;
  question: string;
  choices: string[];
  source_url: string;
  tier: number;
  licence: string;
}

/** One concept checked in an exam result (`ExamConceptOut`). */
export interface ExamConcept {
  concept_id: number;
  correct: boolean;
  confirmed: boolean;
}

/** A stored exam result (`ExamOut`). `passed` and `score` are null when the result has none. */
export interface ExamResult {
  id: number;
  origin: string;
  taken_at: string;
  passed: boolean | null;
  score: number | null;
  status: string;
  concepts: ExamConcept[];
}
