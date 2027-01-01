/**
 * Core client calls for tracks, quiz sources and exam results. Each function takes the
 * CoreClient and goes through its one request path (auth, timeout, error mapping).
 */

import type { CoreClient } from "./coreClient";
import type { Routes } from "./generated/coreApi";
import type {
  AllowedSource,
  DecisionPoint,
  EnqueueResponse,
  ExamResult,
  Goal,
  GoalIn,
  GoalList,
  GoalListIn,
  GoalSource,
  MiniQuestion,
  PointIn,
  SourceIn,
  Track,
  TrackIn,
  TrackPage,
  TrackPatch,
} from "./coreClientTypes";

type GoalOut = Routes["GET /v1/tracks/{track_id}/goals"]["response"][number];
type TrackPatchBody = Routes["PATCH /v1/tracks/{track_id}"]["body"];

/** True when `pace` is one of the four goal paces; the schema types `GoalOut.pace` as plain string. */
function isGoalPace(pace: string): pace is Goal["pace"] {
  return pace === "slow" || pace === "ok" || pace === "fast" || pace === "no_deadline";
}

/** One `GoalOut` as the add-on's `Goal`; an unknown pace throws, naming it. */
function toGoal(out: GoalOut): Goal {
  if (!isGoalPace(out.pace)) throw new Error(`unknown goal pace: ${out.pace}`);
  return { ...out, pace: out.pace };
}

/** True when `status` is one of the three track statuses of the `TrackPatch` body. */
function isTrackStatus(status: string): status is NonNullable<TrackPatchBody["status"]> {
  return status === "active" || status === "paused" || status === "dropped";
}

/** `GET /v1/tracks`: one page, newest first. `beforeId` asks for the page before that track id. */
export function listTracks(client: CoreClient, opts: { limit?: number; beforeId?: number } = {}): Promise<TrackPage> {
  const query: { limit?: number; before_id?: number } = {};
  if (opts.limit !== undefined) query.limit = opts.limit;
  if (opts.beforeId !== undefined) query.before_id = opts.beforeId;
  return client.request("GET /v1/tracks", { query });
}

/** `POST /v1/tracks`: create a track. */
export function createTrack(client: CoreClient, input: TrackIn): Promise<Track> {
  return client.request("POST /v1/tracks", { body: input });
}

/** `GET /v1/tracks/{id}`: one track. */
export function getTrack(client: CoreClient, trackId: number): Promise<Track> {
  return client.request("GET /v1/tracks/{track_id}", { path: { track_id: trackId } });
}

/** `PATCH /v1/tracks/{id}`: change the sent fields of a track. */
export async function patchTrack(client: CoreClient, trackId: number, patch: TrackPatch): Promise<Track> {
  const { status, ...rest } = patch;
  if (status !== undefined && status !== null && !isTrackStatus(status))
    throw new Error(`unknown track status: ${status}`);
  const body: TrackPatchBody = status === undefined ? rest : { ...rest, status };
  return client.request("PATCH /v1/tracks/{track_id}", { path: { track_id: trackId }, body });
}

/** `DELETE /v1/tracks/{id}`: remove a track. */
export async function deleteTrack(client: CoreClient, trackId: number): Promise<void> {
  await client.request("DELETE /v1/tracks/{track_id}", { path: { track_id: trackId } });
}

/** `GET /v1/tracks/{id}/goals`: the goals of a track, with progress and pace. */
export async function listGoals(client: CoreClient, trackId: number): Promise<Goal[]> {
  const res = await client.request("GET /v1/tracks/{track_id}/goals", { path: { track_id: trackId } });
  return res.map(toGoal);
}

/** `POST /v1/tracks/{id}/goals`: create a goal on a track; `deadline` is a date string or null. */
export async function createGoal(client: CoreClient, trackId: number, input: GoalIn): Promise<Goal> {
  const res = await client.request("POST /v1/tracks/{track_id}/goals", { path: { track_id: trackId }, body: input });
  return toGoal(res);
}

/** `PATCH /v1/tracks/{id}/goals/{goal_id}`: set the date of a goal, or clear it with null; replies the goal. */
export async function setGoalDeadline(
  client: CoreClient,
  trackId: number,
  goalId: number,
  deadline: string | null,
): Promise<Goal> {
  const res = await client.request("PATCH /v1/tracks/{track_id}/goals/{goal_id}", {
    path: { track_id: trackId, goal_id: goalId },
    body: { deadline },
  });
  return toGoal(res);
}

/** `GET /v1/tracks/{id}/goals/{goal_id}/sources`: the text sources of a goal. */
export function listGoalSources(client: CoreClient, trackId: number, goalId: number): Promise<GoalSource[]> {
  return client.request("GET /v1/tracks/{track_id}/goals/{goal_id}/sources", {
    path: { track_id: trackId, goal_id: goalId },
  });
}

/** `POST /v1/tracks/{id}/goals/{goal_id}/sources`: add a text source to a goal; replies the new source. */
export function addGoalSource(client: CoreClient, trackId: number, goalId: number, input: SourceIn): Promise<GoalSource> {
  return client.request("POST /v1/tracks/{track_id}/goals/{goal_id}/sources", {
    path: { track_id: trackId, goal_id: goalId },
    body: input,
  });
}

/** `GET /v1/tracks/goals?track_ids=1,2`: the goals of many tracks in one request, keyed by track id. Other tracks are omitted. */
export async function listGoalsBatch(client: CoreClient, trackIds: number[]): Promise<Record<number, Goal[]>> {
  const res = await client.request("GET /v1/tracks/goals", { query: { track_ids: trackIds.join(",") } });
  const out: Record<number, Goal[]> = {};
  for (const [key, goals] of Object.entries(res.goals)) out[Number(key)] = goals.map(toGoal);
  return out;
}

/** `POST /v1/tracks/{id}/goals/{goal_id}/list`: make a list from the goal's missing concepts. */
export function createGoalList(client: CoreClient, trackId: number, goalId: number, input: GoalListIn): Promise<GoalList> {
  return client.request("POST /v1/tracks/{track_id}/goals/{goal_id}/list", {
    path: { track_id: trackId, goal_id: goalId },
    body: input,
  });
}

/** `POST /v1/tracks/{id}/decision-points`: add a decision point after a plan position. */
export function addDecisionPoint(client: CoreClient, trackId: number, input: PointIn): Promise<DecisionPoint> {
  return client.request("POST /v1/tracks/{track_id}/decision-points", { path: { track_id: trackId }, body: input });
}

/** `POST /quiz/sources`: queue a quiz source from a URL (202); returns the job id. */
export async function addQuizSource(client: CoreClient, url: string): Promise<number> {
  const res: EnqueueResponse = await client.request("POST /quiz/sources", { body: { url } });
  return res.id;
}

/** `GET /quiz/sources`: the caller's trusted and pending allowed sources. */
export function listAllowedSources(client: CoreClient): Promise<AllowedSource[]> {
  return client.request("GET /quiz/sources", {});
}

/** `POST /quiz/sources/{id}/trust`: mark an allowed source trusted (204). */
export async function trustAllowedSource(client: CoreClient, sourceId: number): Promise<void> {
  await client.request("POST /quiz/sources/{source_id}/trust", { path: { source_id: sourceId } });
}

/** `POST /quiz/sources/{id}/revoke`: remove an allowed source from the caller's list (204). */
export async function removeAllowedSource(client: CoreClient, sourceId: number): Promise<void> {
  await client.request("POST /quiz/sources/{source_id}/revoke", { path: { source_id: sourceId } });
}

/** The scope of a mini quiz: one page address, or the page sources of one track. */
export type MiniQuizScope = { kind: "page"; pageUrl: string } | { kind: "track"; trackId: number };

/** `GET /quiz/mini`: up to five cached quiz questions, without the answer index; scoped by page or track when given. */
export function miniQuiz(client: CoreClient, scope?: MiniQuizScope): Promise<MiniQuestion[]> {
  const query =
    scope === undefined ? {} : scope.kind === "page" ? { page_url: scope.pageUrl } : { track_id: scope.trackId };
  return client.request("GET /quiz/mini", { query });
}

export type MiniQuizAnswerOut = Routes["POST /quiz/answer"]["response"];

/** `POST /quiz/answer`: check one mini quiz choice; returns whether it is right and the concept's new state. */
export function miniQuizAnswer(client: CoreClient, questionId: number, choice: number): Promise<MiniQuizAnswerOut> {
  return client.request("POST /quiz/answer", { body: { question_id: questionId, choice } });
}

/** `POST /exams/import`: store an exam result JSON as pending; changes no mark. */
export function importExamResult(client: CoreClient, payload: string): Promise<ExamResult> {
  return client.request("POST /exams/import", {}, { rawBody: payload });
}

/** `POST /exams/{id}/confirm`: confirm the listed concepts of an exam result. */
export function confirmExamResult(client: CoreClient, resultId: number, conceptIds: number[]): Promise<ExamResult> {
  return client.request("POST /exams/{result_id}/confirm", {
    path: { result_id: resultId },
    body: { concept_ids: conceptIds },
  });
}

/** `POST /exams/{id}/dismiss`: dismiss an exam result. */
export function dismissExamResult(client: CoreClient, resultId: number): Promise<ExamResult> {
  return client.request("POST /exams/{result_id}/dismiss", { path: { result_id: resultId } });
}
