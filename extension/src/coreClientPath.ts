/**
 * Core client calls for a course path: plan it from a goal, read it, edit its outline, start it, open a lesson
 * and answer a lesson check. Each function takes the CoreClient and goes through its one request path
 * (auth, timeout, error mapping); the route, method and body come from the generated contract.
 */

import type { CoreClient } from "./coreClient";
import type { Schemas } from "./generated/coreApi";

/** A course path as the core sends it: its lessons, the next lesson and the publish state. */
export type PathOut = Schemas["PathOut"];
/** The outline a path is saved with: its lessons in order. */
export type OutlineIn = Schemas["OutlineIn"];
/** The answer to one lesson check question: the choice, whether it is right, and the path. */
export type CheckAnswerOut = Schemas["CheckAnswerOut"];
/** One lesson check answer: the question index and the chosen answer index. */
export type CheckIn = Schemas["CheckIn"];

/** `POST /v1/tracks/{track_id}/goals/{goal_id}/course`: the goal's path, planned now or already there. */
export function planPath(client: CoreClient, trackId: number, goalId: number): Promise<PathOut> {
  return client.request("POST /v1/tracks/{track_id}/goals/{goal_id}/course", {
    path: { track_id: trackId, goal_id: goalId },
  });
}

/** `GET /v1/courses/{course_id}/path`: the path of a course. */
export function getPath(client: CoreClient, courseId: number): Promise<PathOut> {
  return client.request("GET /v1/courses/{course_id}/path", {
    path: { course_id: courseId },
  });
}

/** `PUT /v1/courses/{course_id}/path/outline`: replaces the lessons of a path with `outline`. */
export function saveOutline(client: CoreClient, courseId: number, outline: OutlineIn): Promise<PathOut> {
  return client.request("PUT /v1/courses/{course_id}/path/outline", {
    path: { course_id: courseId },
    body: outline,
  });
}

/** `POST /v1/courses/{course_id}/path/start`: starts the path. */
export function startPath(client: CoreClient, courseId: number): Promise<PathOut> {
  return client.request("POST /v1/courses/{course_id}/path/start", {
    path: { course_id: courseId },
  });
}

/** `POST /v1/courses/{course_id}/lessons/{lesson_id}/open`: opens a lesson; the core answers with the path. */
export function openLesson(client: CoreClient, courseId: number, lessonId: number): Promise<PathOut> {
  return client.request("POST /v1/courses/{course_id}/lessons/{lesson_id}/open", {
    path: { course_id: courseId, lesson_id: lessonId },
  });
}

/** `POST /v1/courses/{course_id}/lessons/{lesson_id}/check`: answers one lesson check question. */
export function answerCheck(client: CoreClient, courseId: number, lessonId: number, input: CheckIn): Promise<CheckAnswerOut> {
  return client.request("POST /v1/courses/{course_id}/lessons/{lesson_id}/check", {
    path: { course_id: courseId, lesson_id: lessonId },
    body: input,
  });
}
