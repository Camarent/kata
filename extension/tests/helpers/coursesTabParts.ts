import { renderGoalsCourses, renderLibraryLists } from "../../src/sidepanelCoursesView";
import { renderGoalsCoursesTab, renderLibraryListsTab } from "../../src/ui/panel/coursesTab";
import type { CoursesTabProps } from "../../src/ui/panel/coursesTab";
import type { PanelHandlers } from "../../src/types";
import type { PanelState } from "../../src/sidepanelState";

/**
 * Courses tab for a panel state, built from the two parts: a sub-screen of either part is drawn alone,
 * otherwise the Goals part then the Library part.
 */
export function renderCoursesAndLists(state: PanelState, handlers: PanelHandlers): HTMLElement {
  const goals = renderGoalsCourses(state, handlers);
  if (goals.subScreenOpen) return goals.element;
  const library = renderLibraryLists(state, handlers);
  if (library.subScreenOpen) return library.element;
  const root = document.createElement("div");
  root.append(goals.element, library.element);
  return root;
}

/** Courses tab for given courses props: the Goals part then the Library part. */
export function renderCoursesTabParts(handlers: PanelHandlers, props: CoursesTabProps): HTMLElement {
  const root = document.createElement("div");
  root.append(renderGoalsCoursesTab(handlers, props), renderLibraryListsTab(handlers, props));
  return root;
}
