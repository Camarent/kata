import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { routeScreen } from "./ui/panel/router";

/** Courses tab: the ready courses with Open course and Delete; Generate course opens the generate screen. Open course shows the course page. */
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
  if (state.courseGenerate) {
    const props = {
      serverDown,
      onCancel: () => handlers.onCloseGenerate?.(),
      onDone: () => handlers.onCloseGenerate?.(),
    };
    return routeScreen("course-generate", props, handlers);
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
    courseLimit: state.courseLimit,
    courseTotal: state.courseTotal,
    loadFailed: state.coursesFailed === true,
    serverDown,
    sort: state.coursesSort ?? "name",
    order: state.coursesOrder ?? "direct",
    onSort: (sort: SortKey, order: SortOrder) => handlers.onSortCourses?.(sort, order),
    onGenerate: () => handlers.onOpenGenerate?.(),
    lists: state.lists,
    onOpenList: (listName: string) => handlers.onOpenList?.(listName),
  };
  return routeScreen("courses-tab", props, handlers);
}
