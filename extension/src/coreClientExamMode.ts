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
interface ExamModeSignalReply {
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

/** Why a session has no proposals (`WhyOut`); `reason` is null when it has some. */
export interface ExamModeProposalsWhy {
  reason: "no_questions" | "pending" | "not_analysed" | "no_concepts" | null;
}

/** `POST /exam-mode/sessions`: the caller's open session, or a new one. */
export function startSession(client: CoreClient, siteHost?: string): Promise<ExamModeSession> {
  const body = siteHost === undefined ? {} : { site_host: siteHost };
  return client.request("POST /exam-mode/sessions", { body });
}

/** `GET /exam-mode/sessions/{id}`: one of the caller's sessions. */
export function getSession(client: CoreClient, sessionId: number): Promise<ExamModeSession> {
  return client.request("GET /exam-mode/sessions/{session_id}", { path: { session_id: sessionId } });
}

/** `GET /exam-mode/rules`: the answer-detection rules file as the core serves it (untrusted, parse before use). */
export function getRules(client: CoreClient): Promise<unknown> {
  return client.request("GET /exam-mode/rules", {});
}

/** `POST /exam-mode/sessions/{id}/end`: end the session by the user's button. Idempotent. */
export function endSession(client: CoreClient, sessionId: number): Promise<ExamModeSession> {
  return client.request("POST /exam-mode/sessions/{session_id}/end", { path: { session_id: sessionId } });
}

/** `POST /exam-mode/sessions/{id}/result`: store the exam result on the session. */
export function saveResult(client: CoreClient, sessionId: number, result: ExamModeResultIn): Promise<ExamModeSession> {
  return client.request("POST /exam-mode/sessions/{session_id}/result", { path: { session_id: sessionId }, body: result });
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
  return client.requestStatus("POST /exam-mode/sessions/{session_id}/signals", { path: { session_id: sessionId }, body: signal });
}

/** Reply body of a page call: 202 `{status, queued}`; `queued` is false when the analysis goes to the cloud. */
interface ExamModePageReply {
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
  return client.requestStatus("POST /exam-mode/sessions/{session_id}/pages", { path: { session_id: sessionId }, body: { text } });
}

/** `GET /exam-mode/sessions/{id}/proposals`: the topic proposals of a closed session. */
export function listProposals(client: CoreClient, sessionId: number): Promise<ExamModeProposal[]> {
  return client.request("GET /exam-mode/sessions/{session_id}/proposals", { path: { session_id: sessionId } });
}

/** `GET /exam-mode/sessions/{id}/proposals/why`: why the session has no proposals (`WhyOut`); null when it has some. */
export function proposalsWhy(client: CoreClient, sessionId: number): Promise<ExamModeProposalsWhy> {
  return client.request("GET /exam-mode/sessions/{session_id}/proposals/why", { path: { session_id: sessionId } });
}

/** `POST /exam-mode/sessions/{id}/proposals/confirm`: confirm a proposal; `topicId` is needed for a name proposal. */
export function confirmProposal(
  client: CoreClient,
  sessionId: number,
  key: string,
  topicId?: number,
): Promise<ExamModeProposalDecision> {
  const body = topicId === undefined ? { key } : { key, topic_id: topicId };
  return client.request("POST /exam-mode/sessions/{session_id}/proposals/confirm", { path: { session_id: sessionId }, body });
}

/** `POST /exam-mode/sessions/{id}/proposals/dismiss`: dismiss a proposal. */
export function dismissProposal(client: CoreClient, sessionId: number, key: string): Promise<ExamModeProposalDecision> {
  return client.request("POST /exam-mode/sessions/{session_id}/proposals/dismiss", { path: { session_id: sessionId }, body: { key } });
}

/** One parsed question of an import preview: its text, choices, marked answer, picked answer (empty when none) and right or wrong mark, with the matched concepts. */
interface ExamImportQuestion {
  position: number;
  question: string;
  choices: string[];
  answer: string;
  picked: string;
  correct: boolean;
  concept_ids: number[];
  proposed_names: string[];
}

/** The import preview: the file's title and its parsed questions. Nothing is saved until the confirm call. */
export interface ExamImportPreview {
  title: string;
  questions: ExamImportQuestion[];
}

/** Reply of `POST /exam-mode/import`: 202 with the ticket to poll. */
export interface ExamImportTicket {
  ticket: number;
  status: string;
}

/** Body of `GET /exam-mode/import/{ticket}`: pending without a preview, ready with one. */
export interface ExamImportPreviewBody {
  ticket: number;
  status: string;
  preview?: ExamImportPreview;
}

/**
 * `POST /exam-mode/import`: send the file's text as the raw body; the core parses it in the background.
 * Returns the ticket (202). Throws on a refusal (413 over the cap, 422 not UTF-8, 503 full).
 */
export function postImport(client: CoreClient, text: string): Promise<ExamImportTicket> {
  return client.request("POST /exam-mode/import", {}, { rawBody: text });
}

/**
 * `GET /exam-mode/import/{ticket}`: 202 while pending, 200 with the preview when ready. Returns the status
 * instead of throwing on it (404, 410, 500 included).
 */
export async function getImport(client: CoreClient, ticket: number): Promise<{ status: number; body?: ExamImportPreviewBody }> {
  const reply = await client.requestStatus("GET /exam-mode/import/{ticket}", { path: { ticket } });
  // MISMATCH, server-side (reported as `ESCALATE: MISMATCH GET /exam-mode/import/{ticket} preview`):
  // the schema types `ImportReadyOut.preview` as `{ [key: string]: unknown }` and declares neither
  // `title` nor `questions`, which the caller reads. Unverified server gap: narrow the dict here.
  return reply as { status: number; body?: ExamImportPreviewBody };
}

/** `POST /exam-mode/import/{ticket}/confirm`: save the kept positions as a finished session; returns its id. */
export function confirmImport(client: CoreClient, ticket: number, positions: number[]): Promise<{ session_id: number }> {
  return client.request("POST /exam-mode/import/{ticket}/confirm", { path: { ticket }, body: { positions } });
}
