import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { routeScreen } from "./ui/panel/router";

/** Courses tab: the ready courses with Open course; Generate course opens the generate screen, New list opens the New list screen. Open course shows the course preview. */
export function renderCoursesView(state: PanelState, handlers: PanelHandlers): HTMLElement {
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
      onCancel: () => handlers.onCloseGenerate?.(),
      onDone: () => handlers.onCloseGenerate?.(),
    };
    return routeScreen("course-generate", props, handlers);
  }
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
    // No list-items read exists in the core client yet, so concepts never load: a list with items
    // shows the could-not-load line, an empty list shows the empty line. Never "ready" with no rows.
    const { name } = state.listScreen;
    const itemCount = state.lists?.find((list) => list.name === name)?.item_count;
    const listState = itemCount === 0 ? ("empty" as const) : ("error" as const);
    return routeScreen(
      "list-detail",
      { name, state: listState, concepts: [] },
      { onBack: () => handlers.onCloseList?.() },
    );
  }
  const props = {
    courses: state.courses ?? [],
    loadFailed: state.coursesFailed === true,
    serverDown,
    sort: state.coursesSort ?? "name",
    order: state.coursesOrder ?? "direct",
    onSort: (sort: SortKey, order: SortOrder) => handlers.onSortCourses?.(sort, order),
    onGenerate: () => handlers.onOpenGenerate?.(),
    onNewList: () => handlers.onNewList?.(),
    lists: state.lists,
    onOpenList: (listName: string) => handlers.onOpenList?.(listName),
  };
  return routeScreen("courses-tab", props, handlers);
}
