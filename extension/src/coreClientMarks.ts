/**
 * Core client calls for marks, review and job status. Each function takes the CoreClient and goes
 * through its one request path (auth, timeout, error mapping).
 */

import type { CoreClient, JobStatus } from "./coreClient";
import type {
  BlockState,
  ConceptMark,
  ConceptMarkState,
  LessonCheckResult,
  MarkRow,
  ReviewArea,
  ReviewConcept,
  ReviewConceptFilter,
  ReviewFilter,
} from "./coreClientTypes";
import { reviewConceptsQuery, reviewQuery } from "./coreClientReview";
import type { Routes } from "./generated/coreApi";

const MARK_STATES = ["known", "learning", "new"] as const;
const BLOCK_STATES = ["new", "learning", "known", "mixed"] as const;
/** The states the lesson check can answer: a mark's state as is, or abstain/known/learning from retrieval. */
const CHECK_STATES = ["known", "learning", "new", "abstain"] as const;

/** One row of the `POST /lesson-check` answer, as the generated route types see it. */
type LessonCheckRow = Routes["POST /lesson-check"]["response"]["results"][number];

/** Narrows a state the core sent (typed as a plain string) to one of the allowed literals; any other value throws. */
function oneOf<T extends string>(allowed: readonly T[], value: string, field: string): T {
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined) throw new Error(`Unexpected ${field} "${value}" from the core`);
  return found;
}

/** Narrows a concept mark row's state; the rest of the row is kept as the core sent it. */
function asConceptMark<R extends { state: string }>(row: R): R & { state: ConceptMarkState } {
  return { ...row, state: oneOf(MARK_STATES, row.state, "concept mark state") };
}

/** Status of one of the caller's jobs. */
export function jobStatus(client: CoreClient, id: number): Promise<JobStatus> {
  return client.request("GET /jobs/{job_id}", { path: { job_id: id } });
}

/** Cancel one of the caller's queued or leased jobs (`POST /jobs/{job_id}/cancel`). */
export async function cancelJob(client: CoreClient, id: number): Promise<void> {
  await client.request("POST /jobs/{job_id}/cancel", { path: { job_id: id } });
}

/** Mark a topic as known. */
export async function setKnown(client: CoreClient, topicId: number): Promise<void> {
  await client.request("PUT /marks/{topic_id}", { path: { topic_id: topicId }, body: { status: "known" } });
}

/** All marks of the caller. */
export function listMarks(client: CoreClient): Promise<MarkRow[]> {
  return client.request("GET /marks", {});
}

/** All concept marks of the caller. */
export async function listConceptMarks(client: CoreClient): Promise<ConceptMark[]> {
  const rows = await client.request("GET /concepts/marks", {});
  return rows.map(asConceptMark);
}

/** Set the state of one concept mark; `evidence` is optional free text. */
export async function setConceptMark(
  client: CoreClient,
  conceptId: number,
  state: ConceptMarkState,
  evidence = "",
): Promise<ConceptMark> {
  const row = await client.request("PUT /concepts/{concept_id}/mark", {
    path: { concept_id: conceptId },
    body: { state, evidence },
  });
  return asConceptMark(row);
}

/** Narrows one lesson check row to the hand result; a retrieval evidence list becomes its source refs joined. */
function asLessonCheckResult(row: LessonCheckRow): LessonCheckResult {
  return {
    concept_id: row.concept_id,
    label: row.label,
    // The core passes a mark's state through, so "new" is a real answer here; the caller only compares against "abstain".
    state: oneOf(CHECK_STATES, row.state, "lesson check state") as LessonCheckResult["state"],
    source: row.source,
    evidence: typeof row.evidence === "string" ? row.evidence : row.evidence.map((hit) => hit.source_ref).join(", "),
  };
}

/** Area > topic tree of the caller's concepts that match the filter, with state counts (`GET /v1/review/tree`). */
export function reviewTree(client: CoreClient, filter: ReviewFilter = {}): Promise<ReviewArea[]> {
  return client.request("GET /v1/review/tree", { query: reviewQuery(filter) });
}

/** The caller's concepts that match the filter, in the given sort and order (`GET /v1/review/concepts`). */
export function reviewConcepts(client: CoreClient, filter: ReviewConceptFilter = {}): Promise<ReviewConcept[]> {
  return client.request("GET /v1/review/concepts", { query: reviewConceptsQuery(filter) });
}

/** Check which of the given concepts the caller knows; results come in input order. */
export async function lessonCheck(client: CoreClient, conceptIds: number[]): Promise<LessonCheckResult[]> {
  const res = await client.request("POST /lesson-check", { body: { concept_ids: conceptIds } });
  return res.results.map(asLessonCheckResult);
}

/** Derived state of a block of concepts from the caller's marks (`POST /concepts/block-state`). */
export async function blockState(client: CoreClient, conceptIds: number[]): Promise<BlockState> {
  const res = await client.request("POST /concepts/block-state", { body: { concept_ids: conceptIds } });
  return oneOf(BLOCK_STATES, res.state, "block state");
}
