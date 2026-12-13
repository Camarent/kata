/**
 * Core client calls for exam mode sessions: start, read and end a session, store its result, record
 * captured questions, and confirm or dismiss the topic proposals. Each function takes the CoreClient
 * and goes through its request paths (auth, timeout, error mapping). Routes: docs/api.md, exam-mode rows.
 */

import type { CoreClient } from "./coreClient";

/** A session as the core returns it (`SessionOut`). Timestamps are ISO strings, `result_date` a date string. */
export interface ExamModeSession {
  id: number;
  site_host: string;
  started_at: string;
  last_activity_at: string;
  ended_at: string | null;
  end_reason: string | null;
  result_date: string | null;
  passed: boolean | null;
  score: string | null;
  picked_topic_ids: number[];
  idle_timeout_seconds: number;
}

/** One topic proposal of a session. `decision` is null until a confirm or dismiss. */
export interface ExamModeProposal {
  key: string;
  concept_id: number | null;
  topic_id: number | null;
  name: string | null;
  /** The state a confirm marks the concept with: `known` for a right answer, `learning` for a weak one. */
  target: string;
  decision: ExamModeProposalDecision | null;
}

/** The exam result to store on a session. */
export interface ExamModeResultIn {
  result_date: string;
  passed: boolean;
  score: string;
  picked_topic_ids: number[];
}

/** One captured question. `picked` is the index of the answer the user chose, or null. */
export interface ExamModeSignalIn {
  position: number;
  question: string;
  choices: string[];
  picked: number | null;
}

/** Reply body of a signal call: 202 `{position, status}` or 200 `{position, recorded: false}`. */
export interface ExamModeSignalReply {
  position: number;
  status?: string;
  recorded?: boolean;
}

/**
 * Typed result of `postSignal`. 202 and 200 carry a body; 409 (session ended), 422, 503 (lane full)
 * and other non-2xx answers carry only the status. No error body is read or stored.
 */
export interface ExamModeSignalOutcome {
  status: number;
  body?: ExamModeSignalReply;
}

/** Reply of a confirm or dismiss call. */
export interface ExamModeProposalDecision {
  decision: string;
  concept_id: number | null;
}

/** `POST /exam-mode/sessions`: the caller's open session, or a new one. */
export function startSession(client: CoreClient, siteHost?: string): Promise<ExamModeSession> {
  const body = siteHost === undefined ? {} : { site_host: siteHost };
  return client.request<ExamModeSession>("POST", "/exam-mode/sessions", body);
}

/** `GET /exam-mode/sessions/{id}`: one of the caller's sessions. */
export function getSession(client: CoreClient, sessionId: number): Promise<ExamModeSession> {
  return client.request<ExamModeSession>("GET", `/exam-mode/sessions/${encodeURIComponent(sessionId)}`);
}

/** `GET /exam-mode/rules`: the answer-detection rules file as the core serves it (untrusted, parse before use). */
export function getRules(client: CoreClient): Promise<unknown> {
  return client.request<unknown>("GET", "/exam-mode/rules");
}

/** `POST /exam-mode/sessions/{id}/end`: end the session by the user's button. Idempotent. */
export function endSession(client: CoreClient, sessionId: number): Promise<ExamModeSession> {
  return client.request<ExamModeSession>("POST", `/exam-mode/sessions/${encodeURIComponent(sessionId)}/end`);
}

/** `POST /exam-mode/sessions/{id}/result`: store the exam result on the session. */
export function saveResult(client: CoreClient, sessionId: number, result: ExamModeResultIn): Promise<ExamModeSession> {
  return client.request<ExamModeSession>("POST", `/exam-mode/sessions/${encodeURIComponent(sessionId)}/result`, result);
}

/**
 * `POST /exam-mode/sessions/{id}/signals`: record one captured question. Returns the status
 * (202 queued, 200 already recorded, 409 ended, 503 lane full) instead of throwing on it.
 */
export function postSignal(
  client: CoreClient,
  sessionId: number,
  signal: ExamModeSignalIn,
): Promise<ExamModeSignalOutcome> {
  return client.requestStatus<ExamModeSignalReply>("POST", `/exam-mode/sessions/${encodeURIComponent(sessionId)}/signals`, signal);
}

/** Reply body of a page call: 202 `{status, queued}`; `queued` is false when the analysis goes to the cloud. */
export interface ExamModePageReply {
  status?: string;
  queued?: boolean;
}

/**
 * `POST /exam-mode/sessions/{id}/pages`: queue one page text for the model fallback. Returns the status
 * (202 queued, 409 ended, 413 over the cap, 503 lane full) instead of throwing on it. Sent once, never retried.
 */
export function postPage(
  client: CoreClient,
  sessionId: number,
  text: string,
): Promise<{ status: number; body?: ExamModePageReply }> {
  return client.requestStatus<ExamModePageReply>("POST", `/exam-mode/sessions/${encodeURIComponent(sessionId)}/pages`, { text });
}

/** `GET /exam-mode/sessions/{id}/proposals`: the topic proposals of a closed session. */
export function listProposals(client: CoreClient, sessionId: number): Promise<ExamModeProposal[]> {
  return client.request<ExamModeProposal[]>("GET", `/exam-mode/sessions/${encodeURIComponent(sessionId)}/proposals`);
}

/** `POST /exam-mode/sessions/{id}/proposals/confirm`: confirm a proposal; `topicId` is needed for a name proposal. */
export function confirmProposal(
  client: CoreClient,
  sessionId: number,
  key: string,
  topicId?: number,
): Promise<ExamModeProposalDecision> {
  const body = topicId === undefined ? { key } : { key, topic_id: topicId };
  return client.request<ExamModeProposalDecision>("POST", `/exam-mode/sessions/${encodeURIComponent(sessionId)}/proposals/confirm`, body);
}

/** `POST /exam-mode/sessions/{id}/proposals/dismiss`: dismiss a proposal. */
export function dismissProposal(client: CoreClient, sessionId: number, key: string): Promise<ExamModeProposalDecision> {
  return client.request<ExamModeProposalDecision>("POST", `/exam-mode/sessions/${encodeURIComponent(sessionId)}/proposals/dismiss`, { key });
}
