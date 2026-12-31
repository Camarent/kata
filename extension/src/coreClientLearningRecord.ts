/**
 * Core client calls for the learning record: a concept's state and evidence, the open lower questions, and the answer to one.
 * Each function takes the CoreClient and goes through its one request path (auth, timeout, error mapping).
 * Types come from the generated contract, not a hand-written copy.
 */

import type { CoreClient } from "./coreClient";
import type { Schemas } from "./generated/coreApi";

export type ConceptRecord = Schemas["ConceptRecordOut"];
export type OpenQuestion = Schemas["OpenQuestionOut"];
export type LowerAnswer = Schemas["kata_core__api__routes__learning_record__AnswerOut"];

/** The state and newest evidence of one concept (`GET /v1/learning-record/concepts/{concept_id}`). */
export function getConceptRecord(client: CoreClient, conceptId: number): Promise<ConceptRecord> {
  return client.request("GET /v1/learning-record/concepts/{concept_id}", { path: { concept_id: conceptId } });
}

/** The open lower questions of the caller, oldest first (`GET /v1/learning-record/questions`). */
export function listLowerQuestions(client: CoreClient): Promise<OpenQuestion[]> {
  return client.request("GET /v1/learning-record/questions", {});
}

/** Answer one open lower question: `lower` true sets the concept to Learning, false keeps it Known (`POST /v1/learning-record/questions/{question_id}/answer`). */
export function answerLowerQuestion(client: CoreClient, questionId: number, lower: boolean): Promise<LowerAnswer> {
  return client.request("POST /v1/learning-record/questions/{question_id}/answer", {
    path: { question_id: questionId },
    body: { lower },
  });
}
