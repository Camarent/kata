/**
 * Core client calls for courses: list, create, regenerate, delete, progress, and the user-facing text of a failed course create or delete.
 * Each function takes the CoreClient and goes through its one request path (auth, timeout, error mapping).
 */

import type { CoreClient } from "./coreClient";
import type { CourseAccepted, CourseListMeta, CourseSummary, ProgressDoc } from "./coreClientTypes";
import { CoreHttpError } from "./coreClientErrors";
import type { Schemas } from "./generated/coreApi";

/** Answer of `GET /v1/courses/{id}/progress`. `revision` is 0 and `doc` null when never saved. */
export interface CourseProgress {
  revision: number;
  doc: ProgressDoc | null;
}

/** Answer of `PUT /v1/courses/{id}/progress`. */
export interface ProgressSaved {
  revision: number;
  evidence_written: number;
}

/** One concept in a course's regenerate preview. `label` is empty and `state` is `missing` when the concept is no longer visible. `mastery` is the caller's mastery of the concept. */
export interface CourseConcept {
  id: number;
  label: string;
  state: "new" | "learning" | "known" | "missing";
  mastery: number;
}

/**
 * Answer of `GET /v1/courses/{id}/regenerate-preview`: what a regenerate would keep, add and drop against the
 * caller's marks. `carried` and `dropped` are the course's concepts; `added` is not part of the course yet.
 */
export interface RegeneratePreview {
  carried: CourseConcept[];
  added: CourseConcept[];
  dropped: CourseConcept[];
}

/** The caller's ready courses, newest first (first page of `GET /v1/courses`). */
export async function listCourses(client: CoreClient): Promise<CourseSummary[]> {
  const res = await client.request("GET /v1/courses", {});
  return res.items.filter((course) => course.status === "ready");
}

/** Every course of the caller in the first page, whatever its status, plus the course limit and total count (for "n of limit"). */
export async function listCoursesMeta(client: CoreClient): Promise<CourseListMeta> {
  const res = await client.request("GET /v1/courses", {});
  return {
    items: res.items,
    limit: res.limit,
    next_before_id: res.next_before_id,
    total: res.total,
  };
}

/**
 * Queue a new course (`POST /v1/courses`). With a list id the course is queued for that list's concepts
 * (`POST /v1/lists/{list_id}/course`). Throws CoreHttpError with `code` on 409/422.
 */
export function createCourse(client: CoreClient, title: string, listId?: number): Promise<CourseAccepted> {
  if (listId === undefined) return client.request("POST /v1/courses", { body: { title } });
  return client.request("POST /v1/lists/{list_id}/course", { path: { list_id: listId }, body: { title } });
}

/** Queue a rebuild of a course (`POST /v1/courses/{id}/regenerate`). Throws CoreHttpError with `code` on 409/404. */
export function regenerateCourse(client: CoreClient, courseId: number): Promise<CourseAccepted> {
  return client.request("POST /v1/courses/{course_id}/regenerate", { path: { course_id: courseId } });
}

/** What regenerating the course would keep, add and drop (`GET /v1/courses/{id}/regenerate-preview`). Writes nothing. */
export async function regeneratePreview(client: CoreClient, courseId: number): Promise<RegeneratePreview> {
  const res = await client.request("GET /v1/courses/{course_id}/regenerate-preview", { path: { course_id: courseId } });
  return { carried: res.carried.map(toCourseConcept), added: res.added.map(toCourseConcept), dropped: res.dropped.map(toCourseConcept) };
}

/** The concept states the UI knows. The schema types `state` as a plain string; this list narrows it. */
const CONCEPT_STATES: readonly CourseConcept["state"][] = ["new", "learning", "known", "missing"];

/** Narrows one schema concept to CourseConcept; a state outside CONCEPT_STATES throws (the server contract broke). */
function toCourseConcept(concept: Schemas["CarriedConceptOut"]): CourseConcept {
  const state = CONCEPT_STATES.find((known) => known === concept.state);
  if (state === undefined) throw new Error(`unknown concept state from core: ${concept.state}`);
  return { id: concept.id, label: concept.label, mastery: concept.mastery, state };
}

/** Short, user-facing text for a failed course create or delete. */
export function courseErrorText(err: unknown): string {
  const code = err instanceof CoreHttpError ? err.code : undefined;
  switch (code) {
    case "course_limit":
      return "You have reached your course limit. Delete a course to add another.";
    case "course_name_taken":
      return "A course with this name already exists. Choose another title.";
    case "course_title_empty":
      return "Enter a course title.";
    case "needs_cloud":
      return "This needs a cloud model. Add a cloud token to turn it on.";
    default:
      return "Could not save the course. Try again.";
  }
}

/** Delete a course. Resolves true when deleted, false when it was already gone (404). */
export async function deleteCourse(client: CoreClient, courseId: number): Promise<boolean> {
  try {
    await client.request("DELETE /v1/courses/{course_id}", { path: { course_id: courseId } });
    return true;
  } catch (err) {
    if (err instanceof CoreHttpError && err.status === 404) return false;
    throw err;
  }
}

/** The stored progress document of a course and its revision. */
export function getProgress(client: CoreClient, courseId: number): Promise<CourseProgress> {
  return client.request("GET /v1/courses/{course_id}/progress", { path: { course_id: courseId } });
}

/**
 * Save a progress document (already serialised as JSON) when `revision` is still the stored one.
 * Throws CoreConflictError (412) when the revision moved.
 */
export function putProgress(client: CoreClient, courseId: number, docJson: string, revision: number): Promise<ProgressSaved> {
  return client.request("PUT /v1/courses/{course_id}/progress", { path: { course_id: courseId } }, {
    rawBody: docJson,
    ifMatch: revision,
  });
}

/** The course calls of one CoreClient, bound to it: `client.courses.listCourses()` and so on. */
export interface CoursesApi {
  listCourses(): Promise<CourseSummary[]>;
  listCoursesMeta(): Promise<CourseListMeta>;
  createCourse(title: string, listId?: number): Promise<CourseAccepted>;
  regenerateCourse(courseId: number): Promise<CourseAccepted>;
  regeneratePreview(courseId: number): Promise<RegeneratePreview>;
  deleteCourse(courseId: number): Promise<boolean>;
  getProgress(courseId: number): Promise<CourseProgress>;
  putProgress(courseId: number, docJson: string, revision: number): Promise<ProgressSaved>;
}

/** Builds the course calls of `client`; each goes through the client's one request path. */
export function coursesApi(client: CoreClient): CoursesApi {
  return {
    listCourses: () => listCourses(client),
    listCoursesMeta: () => listCoursesMeta(client),
    createCourse: (title, listId) => createCourse(client, title, listId),
    regenerateCourse: (courseId) => regenerateCourse(client, courseId),
    regeneratePreview: (courseId) => regeneratePreview(client, courseId),
    deleteCourse: (courseId) => deleteCourse(client, courseId),
    getProgress: (courseId) => getProgress(client, courseId),
    putProgress: (courseId, docJson, revision) => putProgress(client, courseId, docJson, revision),
  };
}
