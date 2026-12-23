/**
 * Core client calls for concept matching: list the open match questions, list a concept's merges and undo one merge.
 * Each function takes the CoreClient and goes through its one request path (auth, timeout, error mapping).
 */
import type { CoreClient } from "./coreClient";
import type { MatchQuestion, MergeReason } from "./coreClientTypes";

/** The open match questions, oldest first (`GET /v1/graph/match/questions`). */
export function listMatchQuestions(client: CoreClient): Promise<MatchQuestion[]> {
  return client.request("GET /v1/graph/match/questions", {});
}

/** The merges of one concept, with their quote, model and undone state (`GET /v1/graph/concepts/{concept_id}/merges`). */
export function listConceptMerges(client: CoreClient, conceptId: number): Promise<MergeReason[]> {
  return client.request("GET /v1/graph/concepts/{concept_id}/merges", { path: { concept_id: conceptId } });
}

/** Undo one concept merge by its merge id (`POST /v1/graph/merges/{merge_id}/undo`). Rejects when the core refuses it. */
export async function undoMerge(client: CoreClient, mergeId: number): Promise<void> {
  await client.request("POST /v1/graph/merges/{merge_id}/undo", { path: { merge_id: mergeId } });
}
