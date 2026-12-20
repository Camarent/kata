/**
 * Core client calls for concept matching: list the open match questions, answer one and undo one concept merge.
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

/** Answer to a match question: `accept` applies the merge, `reject` applies nothing. */
export type MatchAnswer = "accept" | "reject";

/** Answer one open match question (`POST /v1/graph/match/questions/{question_id}/accept` or `/reject`). */
export async function answerMatchQuestion(client: CoreClient, questionId: number, answer: MatchAnswer): Promise<void> {
  if (answer === "accept") {
    await client.request("POST /v1/graph/match/questions/{question_id}/accept", { path: { question_id: questionId } });
    return;
  }
  await client.request("POST /v1/graph/match/questions/{question_id}/reject", { path: { question_id: questionId } });
}

/** Undo one concept merge by its merge id (`POST /v1/graph/merges/{merge_id}/undo`). Rejects when the core refuses it. */
export async function undoMerge(client: CoreClient, mergeId: number): Promise<void> {
  await client.request("POST /v1/graph/merges/{merge_id}/undo", { path: { merge_id: mergeId } });
}
