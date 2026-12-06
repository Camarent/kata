import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import type { CourseSummary } from "../../coreClient";
import { askConfirm } from "../confirm";
import { SortControl, type SortKey, type SortOrder } from "../sortControl";
import { mountPreactRoot } from "../jsx/mount";
import { COURSE_VERSION_LABEL, COURSES_TAB_TEXT } from "../strings";
import type { CourseLink } from "../../messages";
import type { NamedList } from "../../coreClientTypes";
import { userMessage } from "../userMessage";

const COURSES = COURSES_TAB_TEXT.courses;
const LISTS = COURSES_TAB_TEXT.lists;
const LISTS_NOTE = COURSES_TAB_TEXT.listsNote;
const NO_COURSES = COURSES_TAB_TEXT.noCourses;
const NO_LISTS = COURSES_TAB_TEXT.noLists;
const OPEN_LIST = COURSES_TAB_TEXT.openList;
const OPEN_COURSE = COURSES_TAB_TEXT.openCourse;
const GENERATE = COURSES_TAB_TEXT.generate;
const LOAD_FAILED = COURSES_TAB_TEXT.loadFailed;
const SERVER_DOWN = COURSES_TAB_TEXT.serverDown;
const DELETE = COURSES_TAB_TEXT.deleteCourse;
const DELETE_ASK = COURSES_TAB_TEXT.deleteAsk;
const DELETE_YES = COURSES_TAB_TEXT.deleteYes;
const DELETE_FAILED = COURSES_TAB_TEXT.deleteFailed;

/** Asks before deleting: the confirm box opens inside the row; a failed delete shows the error line. */
async function confirmDelete(
  handlers: PanelHandlers,
  row: HTMLElement,
  courseId: number,
  setError: (text: string) => void,
): Promise<void> {
  setError("");
  const ok = await askConfirm(row, { message: DELETE_ASK, confirmLabel: DELETE_YES });
  if (!ok) return;
  try {
    await handlers.onDeleteCourse(courseId);
  } catch {
    setError(DELETE_FAILED);
  }
}

/** Opens a course; a refused open shows its error text on the error line and turns the button on again. */
async function openCourse(
  handlers: PanelHandlers,
  button: HTMLButtonElement,
  courseId: number,
  setError: (text: string) => void,
): Promise<void> {
  setError("");
  button.disabled = true;
  try {
    await handlers.onOpenCourse(courseId);
  } catch (err) {
    setError(userMessage(err));
  } finally {
    button.disabled = false;
  }
}

/** Props of the courses tab: the ready courses and the state of the core connection. */
export interface CoursesTabProps {
  courses: (Pick<CourseSummary, "id" | "title" | "version"> & { created_at?: string })[];
  /** Course limit of the server; the tab shows "n of limit" when it is above 0. */
  courseLimit?: number;
  /** Courses counted against the limit; defaults to the number of listed courses. */
  courseTotal?: number;
  /** True when the courses could not be loaded; shows the could-not-load text instead of the list. */
  loadFailed: boolean;
  /** True when the core is down; Generate course is then off. */
  serverDown: boolean;
  /** Opens the generate screen. */
  onGenerate: () => void;
  /** Sort key of the list; unset means name. The panel keeps it across redraws. */
  sort?: SortKey;
  /** Sort direction of the list; unset means direct. */
  order?: SortOrder;
  /** The owner changed the sort key or direction; the panel stores it and redraws. */
  onSort?: (sort: SortKey, order: SortOrder) => void;
  /** Named lists of the Lists section below the courses; unset or empty shows the no-lists text. */
  lists?: NamedList[];
  /** Opens one list's detail screen (handlers.onOpenList). */
  onOpenList?: (listName: string) => void;
}

/** Sort keys the courses list cannot offer: a course has no view count and no relevance, so both are hidden. */
const COURSE_HIDDEN_SORT_KEYS: readonly SortKey[] = ["viewed", "relevance"];

/** Comparator for one sort key: added compares the core created_at, every other key compares the title. */
function courseComparator(sort: SortKey): (a: CourseLink, b: CourseLink) => number {
  if (sort === "added") return (a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? "");
  return (a, b) => a.title.localeCompare(b.title);
}

/** Courses by the sort key, direct or inverse; the list is copied, the props are left as they are. */
function sortCourses(courses: readonly CourseLink[], sort: SortKey, order: SortOrder): CourseLink[] {
  const sorted = [...courses].sort(courseComparator(sort));
  return order === "inverse" ? sorted.reverse() : sorted;
}

/** Lists section below the courses: one row per named list with its Open list button. */
function ListsSection(props: CoursesTabProps): JSX.Element {
  const lists = props.lists ?? [];
  return (
    <section class="lists-section">
      <h3>{LISTS}</h3>
      <p class="lists-note">{LISTS_NOTE}</p>
      {lists.length === 0 ? (
        <p class="empty">{NO_LISTS}</p>
      ) : (
        <ul class="lists-list">
          {lists.map((list) => (
            <li key={list.id}>
              <wa-card class="list-card">
                <span>{list.name}</span>
                <span class="list-count">{list.item_count}</span>
                <button type="button" class="btn" onClick={() => props.onOpenList?.(list.name)}>
                  {OPEN_LIST}
                </button>
              </wa-card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

type CoursesTabViewProps = CoursesTabProps & { readonly handlers: PanelHandlers };

/** Courses tab markup: Generate course, the limit, the notices, then one wa-card per course. */
function CoursesTab(props: CoursesTabViewProps): JSX.Element {
  const [error, setError] = useState("");
  const sort = props.sort ?? "name";
  const order = props.order ?? "direct";
  const { handlers } = props;
  const total = props.courseTotal ?? props.courses.length;
  let body: JSX.Element;
  if (props.loadFailed) {
    body = <p class="error">{LOAD_FAILED}</p>;
  } else if (props.courses.length === 0) {
    body = <p class="empty">{NO_COURSES}</p>;
  } else {
    body = (
      <>
        <SortControl
          sort={sort}
          order={order}
          hidden={COURSE_HIDDEN_SORT_KEYS}
          onChange={(key, next) => props.onSort?.(key, next)}
        />
        <ul class="course-list">
          {sortCourses(props.courses, sort, order).map((course) => (
            <li key={course.id}>
              <wa-card class="course-card">
                <span>{course.title}</span>
                <span class="course-version">{`${COURSE_VERSION_LABEL} ${course.version}`}</span>
                <button
                  type="button"
                  class="btn"
                  disabled={props.serverDown}
                  onClick={(event) => void openCourse(handlers, event.currentTarget, course.id, setError)}
                >
                  {OPEN_COURSE}
                </button>
                <button
                  type="button"
                  class="btn"
                  disabled={props.serverDown}
                  onClick={(event) => {
                    const row = event.currentTarget.closest("li");
                    if (row) void confirmDelete(handlers, row, course.id, setError);
                  }}
                >
                  {DELETE}
                </button>
              </wa-card>
            </li>
          ))}
        </ul>
        <p class="error" role="alert">
          {error}
        </p>
      </>
    );
  }
  return (
    <section class="courses-tab">
      <h2>{COURSES}</h2>
      <button type="button" class="btn" disabled={props.serverDown} onClick={() => props.onGenerate()}>
        {GENERATE}
      </button>
      {(props.courseLimit ?? 0) > 0 && <p class="course-limit">{`${total} of ${props.courseLimit}`}</p>}
      {props.serverDown && <p class="notice">{SERVER_DOWN}</p>}
      {body}
      <ListsSection {...props} />
    </section>
  );
}

/**
 * Courses tab: the ready courses, each with Open course (handlers.onOpenCourse) and Delete (confirmed,
 * then handlers.onDeleteCourse), and Generate course. Below them the Lists section lists the named
 * lists, each with Open list (props.onOpenList).
 * With no courses the tab shows the empty text; with a failed load it shows the could-not-load text.
 */
export function renderCoursesTab(handlers: PanelHandlers, props: CoursesTabProps): HTMLElement {
  return mountPreactRoot(CoursesTab,{ ...props, handlers });
}
