/**
 * Core client calls for concept matching: open match questions, their answers, and the merge list with
 * undo. Each function takes the CoreClient and goes through its one request path (auth, timeout, error mapping).
 */

import type { CoreClient } from "./coreClient";
import type { MatchQuestion, MergeReason } from "./coreClientTypes";

/** Answer to a match question: `accept` applies the merge, `reject` applies nothing. */
export type MatchAnswer = "accept" | "reject";

/** Open match questions, oldest first (`GET /v1/graph/match/questions`). */
export function listMatchQuestions(
  client: CoreClient,
): Promise<MatchQuestion[]> {
  return client.request("GET /v1/graph/match/questions", {});
}

/** Answer one open match question (`POST /v1/graph/match/questions/{question_id}/accept` or `/reject`). */
export async function answerMatchQuestion(
  client: CoreClient,
  questionId: number,
  answer: MatchAnswer,
): Promise<void> {
  if (answer === "accept") {
    await client.request(
      "POST /v1/graph/match/questions/{question_id}/accept",
      {
        path: { question_id: questionId },
      },
    );
    return;
  }
  await client.request("POST /v1/graph/match/questions/{question_id}/reject", {
    path: { question_id: questionId },
  });
}

/** Every merge that touches one concept, active or undone, newest first (`GET /v1/graph/concepts/{concept_id}/merges`). */
export function listConceptMerges(
  client: CoreClient,
  conceptId: number,
): Promise<MergeReason[]> {
  return client.request("GET /v1/graph/concepts/{concept_id}/merges", {
    path: { concept_id: conceptId },
  });
}

/** Reason of one concept merge: quote, model and prompt version (`GET /v1/graph/merges/{merge_id}`). Throws CoreHttpError (404) when unknown. */
export function getMergeReason(
  client: CoreClient,
  mergeId: number,
): Promise<MergeReason> {
  return client.request("GET /v1/graph/merges/{merge_id}", {
    path: { merge_id: mergeId },
  });
}

/** Undo one concept merge so the merged concept is its own row again (`POST /v1/graph/merges/{merge_id}/undo`). */
export async function undoMerge(
  client: CoreClient,
  mergeId: number,
): Promise<void> {
  await client.request("POST /v1/graph/merges/{merge_id}/undo", {
    path: { merge_id: mergeId },
  });
}
