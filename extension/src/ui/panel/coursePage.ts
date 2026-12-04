import { el } from "../dom";
import { COURSE_VERSION_LABEL, TEXT_COURSE_PAGE } from "../strings";

// TEXT_COURSE_PAGE[1] is Start exam: it is not rendered, since the exam route does not exist yet.
const ITEMS = TEXT_COURSE_PAGE[0];
const BACK = TEXT_COURSE_PAGE[2];
const LOAD_FAILED = TEXT_COURSE_PAGE[3];
const NO_ITEMS = TEXT_COURSE_PAGE[4];

/** Props of the course page: the course title, its version, its items and the Back exit. */
export interface CoursePageProps {
  title: string;
  /** Course version; shown as the version label under the title when set. */
  version?: number;
  items: string[];
  loadFailed: boolean;
  onBack: () => void;
}

/**
 * Course page: the course title, its version label, the list of course items and Back to panel. With no
 * items it shows the no-items text; a failed load shows the could-not-load text in place of the items.
 * The page is a section inside the panel, so it has no main and no h1.
 */
export function renderCoursePage(props: CoursePageProps): HTMLElement {
  const page = el("section", undefined, "course-page");
  page.append(el("h2", props.title));
  if (props.version !== undefined) page.append(el("p", `${COURSE_VERSION_LABEL} ${props.version}`, "course-version"));
  if (props.loadFailed) {
    page.append(el("p", LOAD_FAILED, "error"));
  } else if (props.items.length === 0) {
    page.append(el("p", NO_ITEMS, "empty"));
  } else {
    page.append(el("h3", ITEMS));
    const list = el("ul", undefined, "course-items");
    for (const item of props.items) list.append(el("li", item));
    page.append(list);
  }
  const back = el("button", BACK, "btn");
  back.type = "button";
  back.addEventListener("click", () => props.onBack());
  page.append(back);
  return page;
}
