import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import type { ListDetailState } from "./ui/panel/listDetail";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { routeScreen } from "./ui/panel/router";
import { renderGoalsCoursesTab, renderLibraryListsTab } from "./ui/panel/coursesTab";

/** Undo window of the delete-list screen, in milliseconds, before the list is deleted. */
const LIST_DELETE_UNDO_WINDOW_MS = 3000;

/** One part of the courses tab: its element, and whether one of its sub-screens is open (then the element is that sub-screen). */
export interface CoursesPart {
  readonly subScreenOpen: boolean;
  readonly element: HTMLElement;
}

/** Props of the courses section: the courses, the sort, and the Generate course and New list actions. */
function coursesTabProps(state: PanelState, handlers: PanelHandlers) {
  const serverDown = state.link?.serverUp === false;
  return {
    courses: state.courses ?? [],
    loadFailed: state.coursesFailed === true,
    courseWaitEnded: state.courseWaitEnded === true,
    onCheckAgain: () => void handlers.onCheckCourseAgain?.(),
    serverDown,
    sort: state.coursesSort ?? "name",
    order: state.coursesOrder ?? "direct",
    onSort: (sort: SortKey, order: SortOrder) => handlers.onSortCourses?.(sort, order),
    onGenerate: () => handlers.onOpenGenerate?.(),
    onNewList: () => handlers.onNewList?.(),
    lists: state.lists,
    onOpenList: (listName: string) => handlers.onOpenList?.(listName),
  };
}

/** Goals sub-screen (course page, preview, regenerate, generate) that is open, or null when none is. */
function goalsSubScreen(state: PanelState, handlers: PanelHandlers): HTMLElement | null {
  const serverDown = state.link?.serverUp === false;
  if (state.coursePage) {
    const page = state.coursePage;
    const props = {
      title: page.title,
      version: page.version,
      // Unset while the concepts load: the page shows no rows and no empty line until the answer.
      concepts: page.concepts,
      loadFailed: page.conceptsFailed === true,
      onBack: () => handlers.onCloseCourse?.(),
    };
    return routeScreen("course-page", props, undefined);
  }
  if (state.courseRegenerate && state.coursePreview) {
    const preview = state.coursePreview;
    return routeScreen(
      "course-regenerate",
      {
        course: { id: preview.courseId, title: preview.title, version: preview.version },
        onCancel: () => handlers.onCloseCourseRegenerate?.(),
        onDone: () => handlers.onCloseCourseRegenerate?.(),
      },
      handlers,
    );
  }
  if (state.coursePreview) {
    const preview = state.coursePreview;
    return routeScreen(
      "course-detail",
      {
        course: { id: preview.courseId, title: preview.title, version: preview.version },
        // Unset while the concepts load: the preview shows no rows and no empty line until the answer.
        concepts: preview.concepts,
        loadFailed: preview.conceptsFailed === true,
        serverDown,
        onBack: () => handlers.onCloseCoursePreview?.(),
        onRegenerate: () => handlers.onOpenCourseRegenerate?.(preview.courseId),
      },
      handlers,
    );
  }
  if (state.courseGenerate) {
    const props = {
      serverDown,
      lists: state.lists,
      onCancel: () => handlers.onCloseGenerate?.(),
      onDone: () => handlers.onCloseGenerate?.(),
    };
    return routeScreen("course-generate", props, handlers);
  }
  return null;
}

/** Library sub-screen (create, detail, rename, delete list) that is open, or null when none is. */
function librarySubScreen(state: PanelState, handlers: PanelHandlers): HTMLElement | null {
  if (state.listCreate) {
    return routeScreen(
      "list-edit",
      { name: state.listCreate.name, error: state.listCreate.error },
      {
        onSave: (name: string) => void handlers.onCreateList?.(name),
        onCancel: () => handlers.onCloseListCreate?.(),
      },
    );
  }
  if (state.listScreen) {
    // Unset items while the list loads: "loading" shows no rows, no empty line, and keeps Generate course off.
    const screen = state.listScreen;
    if (screen.deleteOpen === true) {
      return routeScreen(
        "list-delete",
        { error: screen.deleteFailed === true },
        {
          onDelete: () => void handlers.onConfirmDeleteList?.(),
          onCancel: () => handlers.onCloseListDelete?.(),
          undoWindowMs: LIST_DELETE_UNDO_WINDOW_MS,
        },
      );
    }
    if (screen.rename) {
      return routeScreen(
        "list-edit",
        { name: screen.rename.name, error: screen.rename.error },
        {
          onSave: (name: string) => void handlers.onRenameList?.(name),
          onCancel: () => handlers.onCloseListRename?.(),
        },
      );
    }
    const items = screen.items ?? [];
    const listState: ListDetailState =
      screen.itemsFailed === true
        ? "error"
        : screen.items === undefined
          ? "loading"
          : items.length === 0
            ? "empty"
            : "ready";
    return routeScreen(
      "list-detail",
      { name: screen.name, state: listState, concepts: items.map((item) => item.label) },
      {
        onBack: () => handlers.onCloseList?.(),
        onRename: () => handlers.onOpenListRename?.(),
        onRemove: (index: number) => void handlers.onRemoveListItem?.(index),
        onDelete: () => handlers.onOpenListDelete?.(),
      },
    );
  }
  return null;
}

/** Goals courses render: its course sub-screen when one is open, else the courses section alone (no lists, no New list button). */
export function renderGoalsCourses(state: PanelState, handlers: PanelHandlers): CoursesPart {
  const screen = goalsSubScreen(state, handlers);
  if (screen !== null) return { subScreenOpen: true, element: screen };
  return { subScreenOpen: false, element: renderGoalsCoursesTab(handlers, coursesTabProps(state, handlers)) };
}

/** Library lists render: its list sub-screen when one is open, else the New list button and the lists section alone. */
export function renderLibraryLists(state: PanelState, handlers: PanelHandlers): CoursesPart {
  const screen = librarySubScreen(state, handlers);
  if (screen !== null) return { subScreenOpen: true, element: screen };
  return { subScreenOpen: false, element: renderLibraryListsTab(handlers, coursesTabProps(state, handlers)) };
}

/** Courses tab: a course sub-screen wins, then a list sub-screen; otherwise the courses with Generate course and New list, then the lists. */
export function renderCoursesView(state: PanelState, handlers: PanelHandlers): HTMLElement {
  return (
    goalsSubScreen(state, handlers) ??
    librarySubScreen(state, handlers) ??
    routeScreen("courses-tab", coursesTabProps(state, handlers), handlers)
  );
}
