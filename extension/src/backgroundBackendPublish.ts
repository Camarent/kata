import type { CoreClient } from "./coreClient";
import type { Backend } from "./backgroundBackendTypes";
import type { ChromeLike } from "./messages";
import type { Session } from "./types";
import { COURSES_TAB_TEXT } from "./ui/strings";

/** What the course calls need from the backend: the API, the signed-in session and its client. */
export interface PublishDeps {
  api: ChromeLike;
  requireSession(): Promise<Session>;
  clientFor(session: Session): CoreClient;
}

/** The course methods of the Backend, built over the shared deps. */
export type PublishBackend = Pick<
  Backend,
  "courses" | "openCourse" | "deleteCourse" | "createCourse" | "regenerateCourse" | "courseConcepts"
>;

/** Builds the course list, open, delete, create, regenerate and concept methods. */
export function createPublishBackend({ api, requireSession, clientFor }: PublishDeps): PublishBackend {
  return {
    async courses() {
      const session = await requireSession();
      const list = await clientFor(session).courses.listCoursesMeta();
      return {
        items: list.items.map((course) => ({
          id: course.id,
          title: course.title,
          version: course.version,
          created_at: course.created_at,
          concept_ids: course.concept_ids,
        })),
        limit: list.limit,
        total: list.total,
      };
    },

    async openCourse(courseId) {
      const session = await requireSession();
      const course = (await clientFor(session).courses.listCourses()).find((listed) => listed.id === courseId);
      if (course === undefined) throw new Error("course is not ready");
      if (!course.open_url) throw new Error(COURSES_TAB_TEXT.notPublished);
      if (!isWebUrl(course.open_url)) throw new Error("course link is outside the core");
      await api.tabs.create({ url: course.open_url });
    },

    async deleteCourse(courseId) {
      const session = await requireSession();
      // deleteCourse resolves false on 404: the course is already gone, which is the state asked for.
      await clientFor(session).courses.deleteCourse(courseId);
    },

    async createCourse(title, listId) {
      const session = await requireSession();
      await clientFor(session).courses.createCourse(title, listId);
    },

    async regenerateCourse(courseId) {
      const session = await requireSession();
      await clientFor(session).courses.regenerateCourse(courseId);
    },

    async courseConcepts(courseId) {
      const session = await requireSession();
      const preview = await clientFor(session).courses.regeneratePreview(courseId);
      // The course's concepts are the carried and dropped ones; added concepts are not in the course yet.
      return [...preview.carried, ...preview.dropped].filter((concept) => concept.state !== "missing");
    },
  };
}

/** True when `url` parses and uses http or https. The core sends the course link, so its origin is not checked. */
function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}
