/**
 * Core client calls for the study front: goals, the daily session, transcript offers and the assistant.
 * Each function takes the CoreClient and goes through its one request path (auth, timeout, error mapping).
 * Types come from the generated contract, not a hand-written copy.
 */

import type { CoreClient } from "./coreClient";
import type { Schemas } from "./generated/coreApi";

export type StudyGoalIn =
  Schemas["kata_core__api__routes__study_goals__GoalIn"];
export type StudyGoalOut =
  Schemas["kata_core__api__routes__study_goals__GoalOut"];
export type StudyImportOut = Schemas["ImportOut"];
export type StudyDailyOut = Schemas["DailyOut"];
export type StudyDailyAnswerIn =
  Schemas["kata_core__api__routes__study_daily__AnswerIn"];
export type StudyDailyAnswerOut =
  Schemas["kata_core__api__routes__study_daily__AnswerOut"];
export type StudyTranscriptIn = Schemas["TranscriptIn"];
export type StudyTranscriptQueuedOut = Schemas["TranscriptQueuedOut"];
export type StudyOffersOut = Schemas["OffersOut"];
export type StudyOfferOut = Schemas["OfferOut"];
export type StudyAssistantStartIn =
  Schemas["kata_core__api__routes__study_assistant__StartIn"];
export type StudyAssistantTurnIn = Schemas["TurnIn"];
export type StudyConversationOut = Schemas["ConversationOut"];

/** Create a study goal (`POST /v1/study/goals`). */
export function createStudyGoal(
  client: CoreClient,
  input: StudyGoalIn,
): Promise<StudyGoalOut> {
  return client.request("POST /v1/study/goals", { body: input });
}

/** The caller's goals, archived ones only when asked (`GET /v1/study/goals`). */
export function listStudyGoals(
  client: CoreClient,
  includeArchived?: boolean,
): Promise<StudyGoalOut[]> {
  return client.request("GET /v1/study/goals", {
    query: includeArchived === undefined ? {} : { include_archived: includeArchived },
  });
}

/** Archive a goal (`POST /v1/study/goals/{goal_id}/archive`). */
export function archiveStudyGoal(
  client: CoreClient,
  goalId: number,
): Promise<StudyGoalOut> {
  return client.request("POST /v1/study/goals/{goal_id}/archive", {
    path: { goal_id: goalId },
  });
}

/** Match the goal's source material to concepts (`POST /v1/study/goals/{goal_id}/import`). */
export function importStudyGoal(
  client: CoreClient,
  goalId: number,
): Promise<StudyImportOut> {
  return client.request("POST /v1/study/goals/{goal_id}/import", {
    path: { goal_id: goalId },
  });
}

/** Today's daily session items (`GET /v1/study/daily`). */
export function getStudyDaily(client: CoreClient): Promise<StudyDailyOut> {
  return client.request("GET /v1/study/daily", {});
}

/** Answer one daily item by its point (`POST /v1/study/daily/items/{point_id}/answer`). */
export function answerStudyDailyItem(
  client: CoreClient,
  pointId: number,
  input: StudyDailyAnswerIn,
): Promise<StudyDailyAnswerOut> {
  return client.request("POST /v1/study/daily/items/{point_id}/answer", {
    path: { point_id: pointId },
    body: input,
  });
}

/** Queue a transcript for offers (`POST /v1/study/transcripts`). */
export function postStudyTranscript(
  client: CoreClient,
  input: StudyTranscriptIn,
): Promise<StudyTranscriptQueuedOut> {
  return client.request("POST /v1/study/transcripts", { body: input });
}

/** The offers a queued transcript produced (`GET /v1/study/transcripts/{job_id}`). */
export function getStudyTranscriptOffers(
  client: CoreClient,
  jobId: number,
): Promise<StudyOffersOut> {
  return client.request("GET /v1/study/transcripts/{job_id}", {
    path: { job_id: jobId },
  });
}

/** Accept a transcript offer (`POST /v1/study/transcripts/offers/{offer_id}/accept`). */
export function acceptStudyOffer(
  client: CoreClient,
  offerId: number,
): Promise<StudyOfferOut> {
  return client.request("POST /v1/study/transcripts/offers/{offer_id}/accept", {
    path: { offer_id: offerId },
  });
}

/** Dismiss a transcript offer (`POST /v1/study/transcripts/offers/{offer_id}/dismiss`). */
export function dismissStudyOffer(
  client: CoreClient,
  offerId: number,
): Promise<StudyOfferOut> {
  return client.request("POST /v1/study/transcripts/offers/{offer_id}/dismiss", {
    path: { offer_id: offerId },
  });
}

/** Start an assistant conversation (`POST /v1/study/assistant/conversations`). */
export function startStudyAssistant(
  client: CoreClient,
  input: StudyAssistantStartIn,
): Promise<StudyConversationOut> {
  return client.request("POST /v1/study/assistant/conversations", {
    body: input,
  });
}

/** Post one turn to an assistant conversation (`POST /v1/study/assistant/conversations/{conversation_id}/turns`). */
export function postStudyAssistantTurn(
  client: CoreClient,
  conversationId: number,
  input: StudyAssistantTurnIn,
): Promise<StudyConversationOut> {
  return client.request(
    "POST /v1/study/assistant/conversations/{conversation_id}/turns",
    { path: { conversation_id: conversationId }, body: input },
  );
}

/** One assistant conversation with its turns (`GET /v1/study/assistant/conversations/{conversation_id}`). */
export function getStudyConversation(
  client: CoreClient,
  conversationId: number,
): Promise<StudyConversationOut> {
  return client.request("GET /v1/study/assistant/conversations/{conversation_id}", {
    path: { conversation_id: conversationId },
  });
}
