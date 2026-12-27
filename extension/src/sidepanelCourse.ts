import type { CourseLink, CourseList } from "./messages";
import type { CourseConcept } from "./coreClientCourses";
import type { ListItem, NamedList } from "./coreClientTypes";
import type { PanelHandlers } from "./types";
import type { CoursePageState, CoursePreviewState, ListScreenState, PanelState } from "./sidepanelState";
import type { PanelChromeLike } from "./sidepanelBoot";
import { panelSend } from "./panelSend";

/** Closes the course page: back to the Courses list. The caller passes the panel state and its redraw. */
function closeCourse(state: PanelState, draw: () => void): void {
  state.coursePage = null;
  draw();
}

/** Named lists for the Courses tab Lists section; a refused list leaves it empty. */
export async function loadPanelLists(api: Pick<PanelChromeLike, "runtime">, state: PanelState): Promise<void> {
  const reply = await api.runtime.sendMessage({ type: "panel:lists" });
  const lists: unknown = reply.ok ? reply.data : undefined;
  state.lists = Array.isArray(lists) ? (lists as NamedList[]) : [];
}

/**
 * Ready courses for the Courses tab. A refused reply keeps the list already shown (so a refused reload does not
 * blank the tab or stop the course poll) and marks the load as failed.
 */
export async function loadPanelCourses(api: Pick<PanelChromeLike, "runtime">, state: PanelState): Promise<void> {
  const reply = await api.runtime.sendMessage({ type: "panel:courses" });
  if (reply.ok) {
    const list = reply.data as CourseList | undefined;
    state.courses = list && Array.isArray(list.items) ? list.items : [];
  }
  state.coursesFailed = !reply.ok;
}

/**
 * The first listed ready course whose concept_ids include one of the given concept ids, in list order;
 * undefined when no listed ready course covers any of them.
 */
export function courseForConcepts(
  courses: readonly CourseLink[] | undefined,
  conceptIds: readonly number[],
): CourseLink | undefined {
  return courses?.find(
    (course) => course.state === "ready" && (course.concept_ids ?? []).some((id) => conceptIds.includes(id)),
  );
}

/**
 * Loads the concepts of a course into `holder` (the course page or the course preview). The holder may be
 * closed or replaced while the request runs, so only the holder that asked takes the answer; a refused or
 * rejected request marks it as failed.
 */
async function loadConcepts(
  api: Pick<PanelChromeLike, "runtime">,
  holder: { concepts?: CourseConcept[]; conceptsFailed?: boolean },
  isCurrent: () => boolean,
  courseId: number,
  draw: () => void,
): Promise<void> {
  try {
    const reply = await api.runtime.sendMessage({ type: "panel:courseConcepts", courseId });
    if (!isCurrent()) return;
    holder.concepts = reply.ok ? ((reply.data as CourseConcept[] | undefined) ?? []) : [];
    holder.conceptsFailed = !reply.ok;
  } catch {
    // The background did not answer (reloaded or unreachable): the holder shows the could-not-load line.
    if (!isCurrent()) return;
    holder.concepts = [];
    holder.conceptsFailed = true;
  }
  draw();
}

/** A list item the panel can draw: a string label and a numeric concept_id (ListItemOut). Anything else is false. */
function isListItem(value: unknown): value is ListItem {
  if (typeof value !== "object" || value === null) return false;
  return "label" in value && typeof value.label === "string" && "concept_id" in value && typeof value.concept_id === "number";
}

/**
 * Loads the concepts of a list into `screen` (the list-detail screen). The screen may be closed while the
 * request runs, so only the screen that asked takes the answer; a refused or rejected request marks it as failed.
 */
async function loadListItems(
  api: Pick<PanelChromeLike, "runtime">,
  screen: ListScreenState,
  isCurrent: () => boolean,
  listId: number,
  draw: () => void,
): Promise<void> {
  try {
    const reply = await api.runtime.sendMessage({ type: "panel:listItems", listId });
    if (!isCurrent()) return;
    const items: unknown = reply.ok ? reply.data : undefined;
    // Entries without a string label or a numeric concept_id are dropped: a blank row is never drawn.
    screen.items = Array.isArray(items) ? items.filter(isListItem) : [];
    screen.itemsFailed = !reply.ok;
  } catch {
    // The background did not answer (reloaded or unreachable): the screen shows the could-not-load line.
    if (!isCurrent()) return;
    screen.items = [];
    screen.itemsFailed = true;
  }
  draw();
}

/** The course handlers of the Courses tab, its course preview and its course page; each change reloads the list from the core. */
export function courseHandlers(deps: {
  api: Pick<PanelChromeLike, "runtime">;
  state: PanelState;
  draw: () => void;
  /** Starts the Courses list poll after a create or regenerate, when the new build is still in progress. */
  startCoursePoll?: () => void;
}): Pick<
  PanelHandlers,
  | "onOpenCourse"
  | "onCloseCourse"
  | "onOpenCoursePreview"
  | "onCloseCoursePreview"
  | "onOpenCourseRegenerate"
  | "onCloseCourseRegenerate"
  | "onOpenGenerate"
  | "onCloseGenerate"
  | "onCheckCourseAgain"
  | "onCreateCourse"
  | "onRegenerateCourse"
  | "onDeleteCourse"
  | "onOpenList"
  | "onCloseList"
  | "onRemoveListItem"
  | "onOpenListDelete"
  | "onCloseListDelete"
  | "onConfirmDeleteList"
  | "onNewList"
  | "onCloseListCreate"
  | "onCreateList"
  | "onOpenListRename"
  | "onCloseListRename"
  | "onRenameList"
> {
  const { api, state, draw, startCoursePoll } = deps;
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
    // Check again after the wait ended: reload the list, clear the line, and poll again while a course is still in progress.
    onCheckCourseAgain: async () => {
      state.courseWaitEnded = false;
      await loadCourses();
      draw();
      startCoursePoll?.();
    },
    async onOpenCourse(courseId: number) {
      const reply = await api.runtime.sendMessage({ type: "panel:openCourse", courseId });
      if (!reply.ok) throw new Error(reply.error);
      const course = state.courses?.find((listed) => listed.id === courseId);
      if (course === undefined) return;
      const page: CoursePageState = { title: course.title, version: course.version };
      // The course page replaces the preview and any regenerate screen; Back then returns to the Courses list.
      state.coursePreview = null;
      state.courseRegenerate = null;
      state.coursePage = page;
      draw();
      await loadConcepts(api, page, () => state.coursePage === page, courseId, draw);
    },
    onCloseCourse: () => closeCourse(state, draw),
    async onOpenCoursePreview(courseId: number) {
      const course = state.courses?.find((listed) => listed.id === courseId);
      if (course === undefined) return;
      const preview: CoursePreviewState = { courseId, title: course.title, version: course.version };
      state.coursePreview = preview;
      draw();
      await loadConcepts(api, preview, () => state.coursePreview === preview, courseId, draw);
    },
    onCloseCoursePreview: () => {
      state.coursePreview = null;
      draw();
    },
    onOpenCourseRegenerate(courseId: number) {
      state.courseRegenerate = { courseId };
      draw();
    },
    onCloseCourseRegenerate() {
      state.courseRegenerate = null;
      draw();
    },
    async onOpenList(listName: string) {
      const list = state.lists?.find((listed) => listed.name === listName);
      const screen: ListScreenState = { name: listName };
      state.listScreen = screen;
      draw();
      // A list missing from the Lists section has no id to ask for: its screen shows the could-not-load line.
      if (list === undefined) {
        screen.items = [];
        screen.itemsFailed = true;
        draw();
        return;
      }
      await loadListItems(api, screen, () => state.listScreen === screen, list.id, draw);
    },
    onCloseList() {
      state.listScreen = null;
      draw();
    },
    async onRemoveListItem(index: number) {
      const screen = state.listScreen;
      const list = state.lists?.find((listed) => listed.name === screen?.name);
      const concept = screen?.items?.[index];
      if (screen === undefined || screen === null || list === undefined || concept === undefined) return;
      const reply = await api.runtime.sendMessage({
        type: "panel:removeListItem",
        listId: list.id,
        conceptId: concept.concept_id,
      });
      if (!reply.ok) throw new Error(reply.error);
      // The Lists section counts come from the core too: reload them with the items.
      await loadPanelLists(api, state);
      // Reload the items so the detail shows what the core now holds.
      await loadListItems(api, screen, () => state.listScreen === screen, list.id, draw);
    },
    onOpenListRename() {
      const screen = state.listScreen;
      if (screen === null || screen === undefined) return;
      screen.rename = { name: screen.name, error: null };
      draw();
    },
    onCloseListRename() {
      const screen = state.listScreen;
      if (screen === null || screen === undefined) return;
      screen.rename = null;
      draw();
    },
    async onRenameList(name: string) {
      const screen = state.listScreen;
      const list = state.lists?.find((listed) => listed.name === screen?.name);
      if (screen === undefined || screen === null || list === undefined) return;
      const reply = await api.runtime.sendMessage({ type: "panel:renameList", listId: list.id, name });
      if (!reply.ok) {
        // A duplicate name (409) gets its own line; the typed name stays in the field for another try.
        screen.rename = { name, error: reply.status === 409 ? "duplicate" : "save" };
        draw();
        return;
      }
      // The detail title and the Lists section both show the new name.
      screen.name = name;
      screen.rename = null;
      await loadPanelLists(api, state);
      draw();
    },
    onOpenListDelete() {
      if (state.listScreen === null || state.listScreen === undefined) return;
      state.listScreen.deleteOpen = true;
      state.listScreen.deleteFailed = false;
      draw();
    },
    onCloseListDelete() {
      if (state.listScreen === null || state.listScreen === undefined) return;
      state.listScreen.deleteOpen = false;
      state.listScreen.deleteFailed = false;
      draw();
    },
    async onConfirmDeleteList() {
      const screen = state.listScreen;
      const list = state.lists?.find((listed) => listed.name === screen?.name);
      if (screen === undefined || screen === null || list === undefined) return;
      const reply = await api.runtime.sendMessage({ type: "panel:deleteList", listId: list.id });
      if (!reply.ok) {
        // A refused delete keeps the list and its delete screen open with the error line.
        screen.deleteFailed = true;
        draw();
        return;
      }
      state.listScreen = null;
      await loadPanelLists(api, state);
      draw();
    },
    onNewList() {
      state.listCreate = { name: "", error: null };
      draw();
    },
    onCloseListCreate() {
      state.listCreate = null;
      draw();
    },
    async onCreateList(name: string) {
      const reply = await api.runtime.sendMessage({ type: "panel:createList", name });
      if (!reply.ok) {
        // A duplicate name (409) gets its own line; any other refusal is the generic save error.
        // The typed name stays in the field so a refused save does not wipe it.
        state.listCreate = { name, error: reply.status === 409 ? "duplicate" : "save" };
        draw();
        return;
      }
      // The new list shows in the Lists section, so it is reloaded before the screen closes.
      await loadPanelLists(api, state);
      state.listCreate = null;
      draw();
    },
    async onCreateCourse(title: string, listId?: number) {
      await panelSend<void>(api, { type: "panel:createCourse", title, listId });
      await loadCourses();
      startCoursePoll?.();
      draw();
    },
    async onRegenerateCourse(courseId: number) {
      await panelSend<void>(api, { type: "panel:regenerateCourse", courseId });
      await loadCourses();
      startCoursePoll?.();
      // An open preview of this course takes the new version and its concepts, as a fresh open would.
      const course = state.courses?.find((listed) => listed.id === courseId);
      if (state.coursePreview?.courseId === courseId && course !== undefined) {
        const preview: CoursePreviewState = { courseId, title: course.title, version: course.version };
        state.coursePreview = preview;
        draw();
        await loadConcepts(api, preview, () => state.coursePreview === preview, courseId, draw);
      }
      draw();
    },
    async onDeleteCourse(courseId: number) {
      const reply = await api.runtime.sendMessage({ type: "panel:deleteCourse", courseId });
      if (!reply.ok) throw new Error(reply.error);
      // The preview is of the deleted course: it closes, so the Courses list shows instead.
      state.coursePreview = null;
      // The list and the "n of limit" count come from the core again, so the deleted course leaves the panel.
      await loadCourses();
      draw();
    },
  };
}
