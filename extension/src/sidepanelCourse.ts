import type { CourseLink, CourseList } from "./messages";
import type { CourseConcept } from "./coreClientCourses";
import type { NamedList } from "./coreClientTypes";
import type { PanelHandlers } from "./types";
import type { CoursePageState, PanelState } from "./sidepanelState";
import { CoreHttpError } from "./coreClient";
import type { PanelChromeLike } from "./sidepanelBoot";

/** Closes the course page: back to the Courses list. The caller passes the panel state and its redraw. */
export function closeCourse(state: PanelState, draw: () => void): void {
  state.coursePage = null;
  draw();
}

/** Named lists for the Courses tab Lists section; a refused list leaves it empty. */
export async function loadPanelLists(api: Pick<PanelChromeLike, "runtime">, state: PanelState): Promise<void> {
  const reply = await api.runtime.sendMessage({ type: "panel:lists" });
  state.lists = reply.ok ? (reply.data as NamedList[] | undefined) ?? [] : [];
}

/** Ready courses for the Courses tab; a refused list leaves it empty and marks the load as failed. */
export async function loadPanelCourses(api: Pick<PanelChromeLike, "runtime">, state: PanelState): Promise<void> {
  const reply = await api.runtime.sendMessage({ type: "panel:courses" });
  const list = reply.ok ? (reply.data as CourseList | undefined) : undefined;
  state.courses = list && Array.isArray(list.items) ? list.items : [];
  state.coursesFailed = !reply.ok;
  state.courseLimit = list?.limit;
  state.courseTotal = list?.total;
}

/**
 * The first listed course whose concept_ids include one of the given concept ids, in list order;
 * undefined when no listed course covers any of them.
 */
export function courseForConcepts(
  courses: readonly CourseLink[] | undefined,
  conceptIds: readonly number[],
): CourseLink | undefined {
  return courses?.find((course) => (course.concept_ids ?? []).some((id) => conceptIds.includes(id)));
}

/**
 * Loads the concepts of the open course page. The page may be closed or replaced while the request runs,
 * so only the page that asked takes the answer; a refused or rejected request marks the page as failed.
 */
async function loadCoursePageConcepts(
  api: Pick<PanelChromeLike, "runtime">,
  state: PanelState,
  page: CoursePageState,
  courseId: number,
  draw: () => void,
): Promise<void> {
  try {
    const reply = await api.runtime.sendMessage({ type: "panel:courseConcepts", courseId });
    if (state.coursePage !== page) return;
    page.concepts = reply.ok ? ((reply.data as CourseConcept[] | undefined) ?? []) : [];
    page.conceptsFailed = !reply.ok;
  } catch {
    // The background did not answer (reloaded or unreachable): the page shows the could-not-load line.
    if (state.coursePage !== page) return;
    page.concepts = [];
    page.conceptsFailed = true;
  }
  draw();
}

/** The course handlers of the Courses tab and its course page; each change reloads the list from the core. */
export function courseHandlers(deps: {
  api: Pick<PanelChromeLike, "runtime">;
  state: PanelState;
  draw: () => void;
}): Pick<
  PanelHandlers,
  | "onOpenCourse"
  | "onCloseCourse"
  | "onOpenGenerate"
  | "onCloseGenerate"
  | "onCreateCourse"
  | "onRegenerateCourse"
  | "onDeleteCourse"
  | "onOpenList"
  | "onCloseList"
> {
  const { api, state, draw } = deps;
  const loadCourses = (): Promise<void> => loadPanelCourses(api, state);
  return {
    onOpenGenerate: () => {
      state.courseGenerate = true;
      draw();
    },
    onCloseGenerate: () => {
      state.courseGenerate = false;
      draw();
    },
    async onOpenCourse(courseId: number) {
      const reply = await api.runtime.sendMessage({ type: "panel:openCourse", courseId });
      if (!reply.ok) throw new Error(reply.error);
      const course = state.courses?.find((listed) => listed.id === courseId);
      if (course === undefined) return;
      const page: CoursePageState = { title: course.title, version: course.version };
      state.coursePage = page;
      draw();
      await loadCoursePageConcepts(api, state, page, courseId, draw);
    },
    onCloseCourse: () => closeCourse(state, draw),
    onOpenList(listName: string) {
      state.listScreen = { name: listName };
      draw();
    },
    onCloseList() {
      state.listScreen = null;
      draw();
    },
    async onCreateCourse(title: string) {
      const reply = await api.runtime.sendMessage({ type: "panel:createCourse", title });
      // A core refusal keeps its status and code so the panel can show the matching text.
      if (!reply.ok) {
        if (reply.status !== undefined) throw new CoreHttpError(reply.status, reply.code);
        throw new Error(reply.error);
      }
      await loadCourses();
      draw();
    },
    async onRegenerateCourse(courseId: number) {
      const reply = await api.runtime.sendMessage({ type: "panel:regenerateCourse", courseId });
      if (!reply.ok) {
        if (reply.status !== undefined) throw new CoreHttpError(reply.status, reply.code);
        throw new Error(reply.error);
      }
      await loadCourses();
      draw();
    },
    async onDeleteCourse(courseId: number) {
      const reply = await api.runtime.sendMessage({ type: "panel:deleteCourse", courseId });
      if (!reply.ok) throw new Error(reply.error);
      // The list and the "n of limit" count come from the core again, so the deleted course leaves the panel.
      await loadCourses();
      draw();
    },
  };
}
