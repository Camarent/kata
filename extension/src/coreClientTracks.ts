/**
 * Core client calls for tracks, quiz sources and exam results. Each function takes the
 * CoreClient and goes through its one request path (auth, timeout, error mapping).
 */

import type { CoreClient } from "./coreClient";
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

/** `GET /v1/tracks`: one page, newest first. `beforeId` asks for the page before that track id. */
export function listTracks(client: CoreClient, opts: { limit?: number; beforeId?: number } = {}): Promise<TrackPage> {
  const query = new URLSearchParams();
  if (opts.limit !== undefined) query.set("limit", String(opts.limit));
  if (opts.beforeId !== undefined) query.set("before_id", String(opts.beforeId));
  const qs = query.toString();
  return client.request<TrackPage>("GET", qs ? `/v1/tracks?${qs}` : "/v1/tracks");
}

/** `POST /v1/tracks`: create a track. */
export function createTrack(client: CoreClient, input: TrackIn): Promise<Track> {
  return client.request<Track>("POST", "/v1/tracks", input);
}

/** `GET /v1/tracks/{id}`: one track. */
export function getTrack(client: CoreClient, trackId: number): Promise<Track> {
  return client.request<Track>("GET", `/v1/tracks/${encodeURIComponent(trackId)}`);
}

/** `PATCH /v1/tracks/{id}`: change the sent fields of a track. */
export function patchTrack(client: CoreClient, trackId: number, patch: TrackPatch): Promise<Track> {
  return client.request<Track>("PATCH", `/v1/tracks/${encodeURIComponent(trackId)}`, patch);
}

/** `DELETE /v1/tracks/{id}`: remove a track. */
export async function deleteTrack(client: CoreClient, trackId: number): Promise<void> {
  await client.request("DELETE", `/v1/tracks/${encodeURIComponent(trackId)}`);
}

/** `GET /v1/tracks/{id}/goals`: the goals of a track, with progress and pace. */
export function listGoals(client: CoreClient, trackId: number): Promise<Goal[]> {
  return client.request<Goal[]>("GET", `/v1/tracks/${encodeURIComponent(trackId)}/goals`);
}

/** `POST /v1/tracks/{id}/goals`: create a goal on a track; `deadline` is a date string or null. */
export function createGoal(client: CoreClient, trackId: number, input: GoalIn): Promise<Goal> {
  return client.request<Goal>("POST", `/v1/tracks/${encodeURIComponent(trackId)}/goals`, input);
}

/** `GET /v1/tracks/{id}/goals/{goal_id}/sources`: the text sources of a goal. */
export function listGoalSources(client: CoreClient, trackId: number, goalId: number): Promise<GoalSource[]> {
  return client.request<GoalSource[]>(
    "GET",
    `/v1/tracks/${encodeURIComponent(trackId)}/goals/${encodeURIComponent(goalId)}/sources`,
  );
}

/** `POST /v1/tracks/{id}/goals/{goal_id}/sources`: add a text source to a goal; replies the new source. */
export function addGoalSource(client: CoreClient, trackId: number, goalId: number, input: SourceIn): Promise<GoalSource> {
  return client.request<GoalSource>(
    "POST",
    `/v1/tracks/${encodeURIComponent(trackId)}/goals/${encodeURIComponent(goalId)}/sources`,
    input,
  );
}

/** `GET /v1/tracks/goals?track_ids=1,2`: the goals of many tracks in one request, keyed by track id. Other tracks are omitted. */
export async function listGoalsBatch(client: CoreClient, trackIds: number[]): Promise<Record<number, Goal[]>> {
  const query = new URLSearchParams({ track_ids: trackIds.join(",") });
  const res = await client.request<{ goals: Record<number, Goal[]> }>("GET", `/v1/tracks/goals?${query.toString()}`);
  return res.goals;
}

/** `POST /v1/tracks/{id}/goals/{goal_id}/list`: make a list from the goal's missing concepts. */
export function createGoalList(client: CoreClient, trackId: number, goalId: number, input: GoalListIn): Promise<GoalList> {
  return client.request<GoalList>(
    "POST",
    `/v1/tracks/${encodeURIComponent(trackId)}/goals/${encodeURIComponent(goalId)}/list`,
    input,
  );
}

/** `POST /v1/tracks/{id}/decision-points`: add a decision point after a plan position. */
export function addDecisionPoint(client: CoreClient, trackId: number, input: PointIn): Promise<DecisionPoint> {
  return client.request<DecisionPoint>("POST", `/v1/tracks/${encodeURIComponent(trackId)}/decision-points`, input);
}

/** `POST /quiz/sources`: queue a quiz source from a URL (202); returns the job id. */
export async function addQuizSource(client: CoreClient, url: string): Promise<number> {
  const res = await client.request<EnqueueResponse>("POST", "/quiz/sources", { url });
  return res.id;
}

/** `GET /quiz/sources`: the caller's trusted and pending allowed sources. */
export function listAllowedSources(client: CoreClient): Promise<AllowedSource[]> {
  return client.request<AllowedSource[]>("GET", "/quiz/sources");
}

/** `POST /quiz/sources/{id}/trust`: mark an allowed source trusted (204). */
export async function trustAllowedSource(client: CoreClient, sourceId: number): Promise<void> {
  await client.request("POST", `/quiz/sources/${encodeURIComponent(sourceId)}/trust`);
}

/** `POST /quiz/sources/{id}/revoke`: remove an allowed source from the caller's list (204). */
export async function removeAllowedSource(client: CoreClient, sourceId: number): Promise<void> {
  await client.request("POST", `/quiz/sources/${encodeURIComponent(sourceId)}/revoke`);
}

/** `GET /quiz/mini`: up to five cached quiz questions, without the answer index. */
export function miniQuiz(client: CoreClient): Promise<MiniQuestion[]> {
  return client.request<MiniQuestion[]>("GET", "/quiz/mini");
}

/** `POST /exams/import`: store an exam result JSON as pending; changes no mark. */
export function importExamResult(client: CoreClient, payload: string): Promise<ExamResult> {
  return client.request<ExamResult>("POST", "/exams/import", undefined, { rawBody: payload });
}

/** `POST /exams/{id}/confirm`: confirm the listed concepts of an exam result. */
export function confirmExamResult(client: CoreClient, resultId: number, conceptIds: number[]): Promise<ExamResult> {
  return client.request<ExamResult>("POST", `/exams/${encodeURIComponent(resultId)}/confirm`, { concept_ids: conceptIds });
}

/** `POST /exams/{id}/dismiss`: dismiss an exam result. */
export function dismissExamResult(client: CoreClient, resultId: number): Promise<ExamResult> {
  return client.request<ExamResult>("POST", `/exams/${encodeURIComponent(resultId)}/dismiss`);
}
