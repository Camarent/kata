import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import type { CourseSummary } from "../../coreClient";
import type { SortKey, SortOrder } from "../sortControl";
import { mountPreactRoot } from "../jsx/mount";
import { COURSE_VERSION_LABEL, COURSES_TAB_TEXT } from "../strings";
import type { CourseLink } from "../../messages";
import type { NamedList } from "../../coreClientTypes";
import { userMessage } from "../userMessage";
import { sortRows } from "./sortRows";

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
const NEW_LIST = COURSES_TAB_TEXT.newList;
const SORT_BY = COURSES_TAB_TEXT.sortBy;
const A_TO_Z = COURSES_TAB_TEXT.aToZ;
const Z_TO_A = COURSES_TAB_TEXT.zToA;
/** The courses sort select offers the two directions of the name sort, as the reference shows. */
const COURSE_ORDER_OPTIONS: ReadonlyArray<readonly [SortOrder, string]> = [
  ["direct", A_TO_Z],
  ["inverse", Z_TO_A],
];

/** Opens a course's preview; a refused open shows its error text on the error line and turns the button on again. */
async function openCourse(
  handlers: PanelHandlers,
  button: HTMLButtonElement,
  courseId: number,
  setError: (text: string) => void,
): Promise<void> {
  setError("");
  button.disabled = true;
  try {
    await handlers.onOpenCoursePreview(courseId);
  } catch (err) {
    setError(userMessage(err));
  } finally {
    button.disabled = false;
  }
}

/** Props of the courses tab: the ready courses and the state of the core connection. */
interface CoursesTabProps {
  courses: (Pick<CourseSummary, "id" | "title" | "version"> & { created_at?: string })[];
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
  /** Named lists of the Lists section below the courses; unset means not loaded yet (no line), an empty array shows the no-lists text. */
  lists?: NamedList[];
  /** Opens one list's detail screen (handlers.onOpenList). */
  onOpenList?: (listName: string) => void;
  /** Opens the New list screen from the top row. */
  onNewList?: () => void;
}

/** Courses by title, direct or inverse; the list is copied, the props are left as they are. */
function sortCourses(courses: readonly CourseLink[], order: SortOrder): CourseLink[] {
  return sortRows(courses, (a, b) => a.title.localeCompare(b.title), order);
}

/**
 * Lists section below the courses: the drafts note, then one row per named list with its name, its item
 * count and its Open list button. Lists not loaded yet draw no empty line.
 */
function ListsSection(props: CoursesTabProps): JSX.Element {
  const { lists } = props;
  let body: JSX.Element | null = null;
  if (lists !== undefined && lists.length === 0) {
    body = <p class="empty">{NO_LISTS}</p>;
  } else if (lists !== undefined) {
    body = (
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
    );
  }
  return (
    <section class="lists-section">
      <h3>{LISTS}</h3>
      <p class="lists-note">{LISTS_NOTE}</p>
      {body}
    </section>
  );
}

type CoursesTabViewProps = CoursesTabProps & { readonly handlers: PanelHandlers };

/** Courses tab markup: Generate course and New list, the notices, one wa-card per course, then the Lists section. */
function CoursesTab(props: CoursesTabViewProps): JSX.Element {
  const [error, setError] = useState("");
  const order = props.order ?? "direct";
  const { handlers } = props;
  let body: JSX.Element;
  if (props.loadFailed) {
    body = <p class="error">{LOAD_FAILED}</p>;
  } else if (props.courses.length === 0) {
    body = <p class="empty">{NO_COURSES}</p>;
  } else {
    body = (
      <>
        <label class="selwrap">
          {SORT_BY}
          <select
            value={order}
            onChange={(event) => {
              const next = COURSE_ORDER_OPTIONS.find(([value]) => value === event.currentTarget.value)?.[0];
              if (next !== undefined) props.onSort?.("name", next);
            }}
          >
            {COURSE_ORDER_OPTIONS.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <ul class="course-list">
          {sortCourses(props.courses, order).map((course) => (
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
      <div class="row">
        <button type="button" class="btn primary" disabled={props.serverDown} onClick={() => props.onGenerate()}>
          {GENERATE}
        </button>
        <button type="button" class="btn" onClick={() => props.onNewList?.()}>
          {NEW_LIST}
        </button>
      </div>
      {props.serverDown && <p class="notice">{SERVER_DOWN}</p>}
      {body}
      <ListsSection {...props} />
    </section>
  );
}

/**
 * Courses tab: the ready courses, each with Open course (handlers.onOpenCoursePreview), and the top row with
 * Generate course and New list (props.onNewList). Below them the Lists section lists the named
 * lists as drafts, each with Open list (props.onOpenList). Delete is on the course preview.
 * With no courses the tab shows the empty text; with a failed load it shows the could-not-load text.
 */
export function renderCoursesTab(handlers: PanelHandlers, props: CoursesTabProps): HTMLElement {
  return mountPreactRoot(CoursesTab,{ ...props, handlers });
}
