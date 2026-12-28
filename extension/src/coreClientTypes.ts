/** Types of the kata core answers: marks, concept scan, course list. Type-only, no runtime code. Response shapes alias the generated schema. */

import type { Routes, Schemas } from "./generated/coreApi";

/** One row of `GET /marks`. */
export type MarkRow = Schemas["MarkOut"];

/** One concept mark of `GET /concepts/marks`. */
export type ConceptMark = Schemas["ConceptMarkOut"];

/** The mark states the add-on writes and narrows stored states to; the schema types `state` as a plain string. */
export type ConceptMarkState = Schemas["ConceptMarkIn"]["state"];

/** A topic the core offers for a page (`candidates` of a classification). */
export type ScanTopicCandidate = Schemas["CandidateOut"];

/** One chunk of a page as the classifier sees it: its index in the page and the first characters of its text. */
export interface ScanChunkHead {
  id: number;
  head: string;
}

/** Classification of a page: the topic it belongs to, or `candidates` to choose from. */
export type ScanClassification = Schemas["ClassificationOut"];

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
  state: "new" | "learning" | "known";
  candidates: ScanConceptCandidate[];
  /** Earlier merges that taught this word's alias; absent on replies from a core that predates merges. */
  alsoKnownAs?: { mergeId: number; label: string }[];
  /** Page urls the word was found on, filled by the concept scan; absent when the scan did not set it. */
  sources?: string[];
}

/**
 * Output of a `scan.extract` job for one block; `blockId` is the integer id the request sent for it.
 * `skipped` is set when the block had nothing to teach.
 */
export interface ScanBlockOutput {
  blockId: number;
  skipped?: boolean;
  /** True when the extract found no concept in the block; a repeat scan then runs no extract for it. Absent: extract again. */
  noConcepts?: boolean;
  concepts: ScanConceptItem[];
}

/**
 * Input of `scanExtract`: the page and topic, and the blocks to extract concepts from.
 * Each block has an integer `id` (its index in the page) and `blockHash` (its content hash, for the per-block memory).
 * `url` and `title` are the page's; `part` is the job's place among the chunks of its scan (0-based index, and their count).
 */
export interface ScanExtractInput {
  areaId: number;
  topicId: number;
  pageKey: string;
  url: string;
  title: string;
  part: { index: number; total: number };
  blocks: { id: number; text: string; blockHash: string }[];
  area: string;
  topic: string;
  known: string[];
}

/** The stored marks of a scanned page, by block hash (`GET /scan/marks`). */
export type PageMarks = Schemas["PageMarksOut"];

/** Concept counts and concept list of one topic (`GET /scan/overview`). */
export type TopicOverview = Schemas["ScanOverviewOut"];

/** A course progress document: item id to {ok, bad} counts (the core checks the shape). */
export type ProgressDoc = NonNullable<Schemas["ProgressGetOut"]["doc"]>;

/** One course of `GET /v1/courses`. */
export type CourseSummary = Schemas["CourseOut"];

/** `GET /v1/courses` with the caller's limit and total course count. */
export type CourseListMeta = Schemas["CoursePageOut"];

/** Answer of `POST /v1/courses` (HTTP 202): the new course and the job building it. */
export type CourseAccepted = Schemas["CourseAcceptedOut"];

/** Review filters shared by `GET /v1/review/tree` and `GET /v1/review/concepts`. `ids` is the "Only this page" set. */
export interface ReviewFilter {
  q?: string;
  states?: ConceptMarkState[];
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
export const DEFAULT_REVIEW_SORT: ReviewSortChoice = {
  sort: "name",
  order: "asc",
};

/** New, learning and known counts of a review tree node. */
export type ReviewCounts = Schemas["CountsOut"];

/** One topic of `GET /v1/review/tree`. */
export type ReviewTopic = Schemas["kata_core__api__routes__review__TopicOut"];

/** One area of `GET /v1/review/tree`. */
export type ReviewArea = Schemas["AreaOut"];

/** Input of `reviewConcepts`: the shared filters plus the list sort. */
export interface ReviewConceptFilter extends ReviewFilter {
  sort?: ReviewSort;
  order?: ReviewOrder;
}

/** One concept of `GET /v1/review/concepts`. Dates are ISO strings; `last_viewed_at` is null when never viewed. */
export type ReviewConcept = Schemas["ReviewConceptOut"];

/** Sort fields of `GET /concepts/sorted`. */
export type ConceptSortField = "name" | "added" | "viewed" | "relevance";

/** Sort order of `GET /concepts/sorted`. */
export type ConceptSortOrder = "asc" | "desc";

/** One concept of `GET /concepts/sorted`: the caller's visible concepts that are not ignored. */
export type ConceptListRow = Schemas["ConceptListOut"];

/** Derived state of a block of concepts (`POST /concepts/block-state`). */
export type BlockState = "new" | "learning" | "known" | "mixed";

/** One ignored concept of `GET /concepts/ignored`. */
export type IgnoredConcept = Schemas["IgnoredConceptOut"];

/** One named list of the caller (`GET /v1/lists`): its id, its name and how many concepts it holds. */
export type NamedList = Schemas["ListOut"];

/** One concept on a list (`GET /v1/lists/{id}/items`): its label and the topic it sits under. */
export type ListItem = Schemas["ListItemOut"];

/** One alias of a concept (`GET`/`POST /concepts/{id}/aliases`); `private` when the caller owns it. */
export type ConceptAlias = Schemas["ConceptAliasOut"];

/** Answer of `POST /summary`: a cached summary (200), or a queued job id (202). */
export type SummaryReply = Routes["POST /summary"]["response"];

/** One joke of `GET /jokes/next`, with its source attribution and licence. */
export type Joke = Schemas["JokeOut"];

/** One enabled joke source of `GET /jokes/sources`. */
export type JokeSource = Schemas["kata_core__api__routes__jokes__SourceOut"];

/** One step of a track's plan (`ItemOut` in docs/openapi.json). */
type TrackItem = Schemas["ItemOut"];

/** A learning track (`TrackOut`). `status` is "active", "paused" or "dropped". */
export type Track = Schemas["TrackOut"];

/** One page of `GET /v1/tracks`; `next_before_id` is null on the last page. */
export type TrackPage = Schemas["TrackPageOut"];

/** Body of `POST /v1/tracks` (`TrackIn`). */
export interface TrackIn {
  name: string;
  deadline: string;
  priority?: number;
  items?: Schemas["ItemIn"][];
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
export type Goal = Schemas["kata_core__api__routes__track_goals__GoalOut"];

/** A text source added to a goal (`SourceOut`). */
export type GoalSource =
  Schemas["kata_core__api__routes__track_goals__SourceOut"];

/** Body of `POST /v1/tracks/{id}/goals/{goal_id}/sources` (`SourceIn`). `concept_ids` links the source to concepts. */
export interface SourceIn {
  kind: "text" | "file" | "page";
  label: string;
  body: string;
  concept_ids?: number[];
}

/** A list made from a goal's missing concepts (`GoalListOut`). */
export type GoalList = Schemas["GoalListOut"];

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
export type DecisionPoint = Schemas["PointOut"];

/** Reply of `POST /quiz/sources` (202): the id of the queued job. */
export type EnqueueResponse = Schemas["EnqueueResponse"];

/** One row of `GET /quiz/sources`: a host the caller trusts or has requested (status "trusted" or "pending"). */
export type AllowedSource = Schemas["AllowedSourceOut"];

/** One item of `GET /quiz/mini` (no answer index): the question, its choices and the source link. */
export type MiniQuestion = Schemas["QuestionOut"];

/** One concept checked in an exam result (`ExamConceptOut`). */
type ExamConcept = Schemas["ExamConceptOut"];

/** A stored exam result (`ExamOut`). `passed` and `score` are null when the result has none. */
export type ExamResult = Schemas["ExamOut"];

/** One open match question: `answer` may mean concept `to_concept_id` instead of `from_concept_id` (`MatchQuestionOut`). */
export type MatchQuestion = Schemas["MatchQuestionOut"];

/** Reason of one concept merge: quote, model, prompt version and undone state (`ConceptMergeOut`). */
export type MergeReason = Schemas["ConceptMergeOut"];
