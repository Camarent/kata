import type { PanelHandlers } from "./types";
import type { CoursePathState, PanelState } from "./sidepanelState";
import { COURSE_WAIT_COPY } from "./ui/strings";
import type { ListDetailState } from "./ui/panel/listDetail";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { routeScreen } from "./ui/panel/router";
import { removePathCourse, renderGoalsCoursesTab, renderLibraryListsTab } from "./ui/panel/coursesTab";
import { PATH_COPY } from "./ui/panel/pathCopy";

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

/** Copy of the path screen's own lines and its Back and Try again controls. */
const PATH_TEXT = {
  back: "Back",
  loading: "Loading the course path.",
  loadFailed: "The course path could not be loaded.",
  tryAgain: "Try again",
} as const;

/** A plain button for the path screen's own controls; the click runs `onClick`. */
function textButton(text: string, className: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.addEventListener("click", onClick);
  return button;
}

/**
 * The open path of a path course: its outline when the path is not accepted or Edit outline was pressed, else its
 * lessons. Around it: Back, the loading or could-not-load line, and the wait line with Check again.
 */
function pathSubScreen(entry: CoursePathState, state: PanelState, handlers: PanelHandlers): HTMLElement {
  const serverDown = state.link?.serverUp === false;
  const wrapper = document.createElement("div");
  wrapper.className = "path-screen";
  wrapper.append(textButton(PATH_TEXT.back, "btn", () => handlers.onClosePath()));
  if (entry.waitEnded === true) {
    const line = document.createElement("p");
    line.className = "notice course-wait-ended";
    line.textContent = COURSE_WAIT_COPY.line;
    line.append(" ", textButton(COURSE_WAIT_COPY.checkAgain, "btn course-check-again", () => void handlers.onRetryPath()));
    wrapper.append(line);
  }
  const path = entry.path;
  if (path === undefined) {
    const line = document.createElement("p");
    if (entry.loadFailed === true) {
      line.className = "error";
      line.textContent = PATH_TEXT.loadFailed;
      // Remove course stays here: a path whose goal is gone cannot load, so this screen is its only way out.
      const removeFromFailedScreen = async (): Promise<void> => {
        const deleted = await removePathCourse(wrapper, entry.courseId, handlers.onDeleteCourse, (text) => {
          line.textContent = text;
        });
        if (deleted) handlers.onClosePath();
      };
      wrapper.append(
        line,
        textButton(PATH_TEXT.tryAgain, "btn", () => void handlers.onRetryPath()),
        textButton(PATH_COPY.lessons.removeCourse, "btn delete", () => void removeFromFailedScreen()),
      );
    } else {
      line.className = "notice";
      line.textContent = PATH_TEXT.loading;
      wrapper.append(line);
    }
    return wrapper;
  }
  if (!path.accepted || entry.editing === true) {
    wrapper.append(
      routeScreen(
        "path-outline",
        { path, serverDown },
        {
          onSave: (outline) => handlers.onSaveOutline(outline),
          onStart: () => handlers.onStartPath(),
          onCancelOutline: () => handlers.onCancelOutline(),
        },
      ),
    );
    return wrapper;
  }
  wrapper.append(
    routeScreen(
      "path-lessons",
      { path, serverDown },
      {
        onOpenLesson: (lessonId) => handlers.onOpenLesson(lessonId),
        // Read on the lesson opens the course site, as Read on the course site does; a failed open rejects to the screen.
        onReadLesson: () => handlers.onOpenCourse(entry.courseId),
        onAnswer: (lessonId, question, choice) => handlers.onAnswerCheck(lessonId, question, choice),
        onOpenCourse: (courseId) => handlers.onOpenCourse(courseId),
        onEditOutline: () => handlers.onEditOutline(),
        // Remove course deletes the course, then the Goals tab shows the list again.
        onRemove: async (courseId) => {
          await handlers.onDeleteCourse(courseId);
          handlers.onClosePath();
        },
      },
    ),
  );
  return wrapper;
}

/** Goals sub-screen (course page, path, preview, regenerate, generate) that is open, or null when none is. */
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
  if (state.coursePath) return pathSubScreen(state.coursePath, state, handlers);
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
