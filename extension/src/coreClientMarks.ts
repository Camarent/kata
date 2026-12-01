/**
 * Core client calls for marks, review and job status. Each function takes the CoreClient and goes
 * through its one request path (auth, timeout, error mapping).
 */

import type { CoreClient, JobStatus } from "./coreClient";
import type {
  BlockState,
  ConceptMark,
  LessonCheckResult,
  MarkRow,
  ReviewArea,
  ReviewConcept,
  ReviewConceptFilter,
  ReviewFilter,
} from "./coreClientTypes";
import { reviewQuery } from "./coreClientReview";

/** Status of one of the caller's jobs. */
export function jobStatus(client: CoreClient, id: number): Promise<JobStatus> {
  return client.request<JobStatus>("GET", `/jobs/${encodeURIComponent(id)}`);
}

/** Mark a topic as known. */
export async function setKnown(client: CoreClient, topicId: number): Promise<void> {
  await client.request("PUT", `/marks/${encodeURIComponent(topicId)}`, { status: "known" });
}

/** All marks of the caller. */
export function listMarks(client: CoreClient): Promise<MarkRow[]> {
  return client.request<MarkRow[]>("GET", "/marks");
}

/** All concept marks of the caller. */
export function listConceptMarks(client: CoreClient): Promise<ConceptMark[]> {
  return client.request<ConceptMark[]>("GET", "/concepts/marks");
}

/** Set the state of one concept mark; `evidence` is optional free text. */
export function setConceptMark(
  client: CoreClient,
  conceptId: number,
  state: ConceptMark["state"],
  evidence = "",
): Promise<ConceptMark> {
  return client.request<ConceptMark>("PUT", `/concepts/${encodeURIComponent(conceptId)}/mark`, { state, evidence });
}

/** Area > topic tree of the caller's concepts that match the filter, with state counts (`GET /v1/review/tree`). */
export function reviewTree(client: CoreClient, filter: ReviewFilter = {}): Promise<ReviewArea[]> {
  return client.request<ReviewArea[]>("GET", `/v1/review/tree?${reviewQuery(filter).toString()}`);
}

/** The caller's concepts that match the filter, in the given sort and order (`GET /v1/review/concepts`). */
export function reviewConcepts(client: CoreClient, filter: ReviewConceptFilter = {}): Promise<ReviewConcept[]> {
  const query = reviewQuery(filter);
  if (filter.sort !== undefined) query.set("sort", filter.sort);
  if (filter.order !== undefined) query.set("order", filter.order);
  return client.request<ReviewConcept[]>("GET", `/v1/review/concepts?${query.toString()}`);
}

/** Check which of the given concepts the caller knows; results come in input order. */
export async function lessonCheck(client: CoreClient, conceptIds: number[]): Promise<LessonCheckResult[]> {
  const res = await client.request<{ results: LessonCheckResult[] }>("POST", "/lesson-check", {
    concept_ids: conceptIds,
  });
  return res.results;
}

/** Derived state of a block of concepts from the caller's marks (`POST /concepts/block-state`). */
export async function blockState(client: CoreClient, conceptIds: number[]): Promise<BlockState> {
  const res = await client.request<{ state: BlockState }>("POST", "/concepts/block-state", { concept_ids: conceptIds });
  return res.state;
}
