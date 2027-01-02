import type { CoreClient } from "./coreClient";
import {
  answerCheck,
  getPath,
  openLesson,
  planPath,
  saveOutline,
  startPath,
  type CheckAnswerOut,
  type CheckIn,
  type OutlineIn,
  type PathOut,
} from "./coreClientPath";
import type { Backend } from "./backgroundBackendTypes";
import type { Session } from "./types";

/** What the path calls need from the backend: the signed-in session and its client. */
interface PathDeps {
  requireSession(): Promise<Session>;
  clientFor(session: Session): CoreClient;
}

/** The path methods of the Backend, built over the shared deps. */
export type PathBackend = Pick<Backend, "planPath" | "getPath" | "saveOutline" | "startPath" | "openLesson" | "answerCheck">;

/** Builds the path methods: plan, read, save the outline, start, open a lesson and answer its check. */
export function createPathBackend({ requireSession, clientFor }: PathDeps): PathBackend {
  return {
    async planPath(trackId, goalId): Promise<PathOut> {
      return planPath(clientFor(await requireSession()), trackId, goalId);
    },

    async getPath(courseId): Promise<PathOut> {
      return getPath(clientFor(await requireSession()), courseId);
    },

    async saveOutline(courseId, outline: OutlineIn): Promise<PathOut> {
      return saveOutline(clientFor(await requireSession()), courseId, outline);
    },

    async startPath(courseId): Promise<PathOut> {
      return startPath(clientFor(await requireSession()), courseId);
    },

    async openLesson(courseId, lessonId): Promise<PathOut> {
      return openLesson(clientFor(await requireSession()), courseId, lessonId);
    },

    async answerCheck(courseId, lessonId, input: CheckIn): Promise<CheckAnswerOut> {
      return answerCheck(clientFor(await requireSession()), courseId, lessonId, input);
    },
  };
}
