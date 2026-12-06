import type { CourseList } from "./messages";
import type { NamedList } from "./coreClientTypes";
import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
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
      state.coursePage = { title: course.title, version: course.version };
      draw();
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
