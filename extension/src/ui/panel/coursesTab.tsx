import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import { SortControl, type SortKey, type SortOrder } from "../sortControl";
import { mountPreactRoot } from "../jsx/mount";
import { COURSE_STATE_TEXT, COURSE_VERSION_LABEL, COURSE_WAIT_COPY, COURSES_TAB_TEXT } from "../strings";
import type { CourseLink } from "../../messages";
import type { NamedList } from "../../coreClientTypes";
import { userMessage } from "../userMessage";
import { askConfirm } from "../confirm";
import { PATH_COPY } from "./pathCopy";
import { sortRows } from "./sortRows";

const COURSES = COURSES_TAB_TEXT.courses;
const LISTS = COURSES_TAB_TEXT.lists;
const LISTS_NOTE = COURSES_TAB_TEXT.listsNote;
const NO_COURSES = COURSES_TAB_TEXT.noCourses;
const NO_LISTS = COURSES_TAB_TEXT.noLists;
const OPEN_COURSE = COURSES_TAB_TEXT.openCourse;
const GENERATE = COURSES_TAB_TEXT.generate;
const LOAD_FAILED = COURSES_TAB_TEXT.loadFailed;
const SERVER_DOWN = COURSES_TAB_TEXT.serverDown;
const NEW_LIST = COURSES_TAB_TEXT.newList;
/** The courses sort control offers the name key only, as the reference shows; the other keys are hidden. */
const COURSE_HIDDEN_KEYS: readonly SortKey[] = ["added", "viewed", "relevance"];

/** Opens a course's preview or a path; a refused open shows its error text on the error line and turns the button on again. */
async function openCourse(
  open: (courseId: number) => Promise<void>,
  button: HTMLButtonElement,
  courseId: number,
  setError: (text: string) => void,
): Promise<void> {
  setError("");
  button.disabled = true;
  try {
    await open(courseId);
  } catch (err) {
    setError(userMessage(err));
  } finally {
    button.disabled = false;
  }
}

/**
 * Remove course of a path, behind a confirm in host: deletes the course through onDelete and resolves true when it
 * was deleted. Resolves false on cancel or when there is no host; a failed delete goes to onFailed as its message.
 */
export async function removePathCourse(
  host: HTMLElement | null,
  courseId: number,
  onDelete: (courseId: number) => Promise<void>,
  onFailed: (text: string) => void,
): Promise<boolean> {
  if (host === null) return false;
  const ok = await askConfirm(host, { message: PATH_COPY.lessons.removeQuestion, confirmLabel: PATH_COPY.lessons.removeConfirm });
  if (!ok) return false;
  try {
    await onDelete(courseId);
    return true;
  } catch (err) {
    onFailed(userMessage(err));
    return false;
  }
}

/** Props of the courses sections: the courses in any build state and the state of the core connection. */
export interface CoursesTabProps {
  courses: Pick<CourseLink, "id" | "title" | "version" | "state" | "error" | "created_at" | "kind">[];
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
  /** True when the list poll stopped waiting on a course still in progress; shows the wait line with Check again. */
  courseWaitEnded?: boolean;
  /** Check again button of the wait line: reloads the list and polls again. */
  onCheckAgain?: () => void;
}

/** Courses by title, direct or inverse; the list is copied, the props are left as they are. */
function sortCourses(courses: readonly CourseLink[], order: SortOrder): CourseLink[] {
  return sortRows(courses, (a, b) => a.title.localeCompare(b.title), order);
}

/**
 * Lists section below the courses: the drafts note, then one row per named list with its name, its item
 * count. The name is the button that opens the list. Lists not loaded yet draw no empty line.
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
              <button type="button" class="btn list-title" onClick={() => props.onOpenList?.(list.name)}>
                {list.name}
              </button>
              <span class="list-count">{list.item_count}</span>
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

/** Courses part markup: heading, Generate course (and New list when withNewList), the notices, one wa-card per course. */
function CoursesBody(props: CoursesTabViewProps & { readonly withNewList: boolean }): JSX.Element {
  const [error, setError] = useState("");
  const order = props.order ?? "direct";
  const { handlers } = props;
  const waitEnded =
    props.courseWaitEnded === true && props.courses.some((course) => course.state === "queued" || course.state === "running");
  let body: JSX.Element;
  if (props.loadFailed) {
    body = <p class="error">{LOAD_FAILED}</p>;
  } else if (props.courses.length === 0) {
    body = <p class="empty">{NO_COURSES}</p>;
  } else {
    body = (
      <>
        <div class="sort-row">
          <SortControl
            sort="name"
            order={order}
            hidden={COURSE_HIDDEN_KEYS}
            onChange={(sort, next) => props.onSort?.(sort, next)}
          />
        </div>
        <ul class="course-list">
          {sortCourses(props.courses, order).map((course) => (
            <li key={course.id}>
              <wa-card class="course-card">
                <span>{course.title}</span>
                <span class="course-version">{`${COURSE_VERSION_LABEL} ${course.version}`}</span>
                <span class="course-state">{COURSE_STATE_TEXT[course.state]}</span>
                {course.state === "failed" && course.error ? <p class="course-error">{course.error}</p> : null}
                {/* A path stays open while it builds: its lessons screen reads the build state. */}
                {(course.state === "queued" || course.state === "running") && course.kind !== "path" ? null : (
                  <button
                    type="button"
                    class="btn"
                    disabled={props.serverDown}
                    onClick={(event) =>
                      void openCourse(
                        course.kind === "path" ? handlers.onOpenPath : handlers.onOpenCoursePreview,
                        event.currentTarget,
                        course.id,
                        setError,
                      )
                    }
                  >
                    {OPEN_COURSE}
                  </button>
                )}
                {/* A path row stays removable when its goal is gone: its path screen cannot open, so Remove is the way out. */}
                {course.kind === "path" ? (
                  <button
                    type="button"
                    class="btn delete"
                    onClick={(event) =>
                      void removePathCourse(
                        event.currentTarget.parentElement,
                        course.id,
                        handlers.onDeleteCourse,
                        setError,
                      )
                    }
                  >
                    {PATH_COPY.lessons.removeCourse}
                  </button>
                ) : null}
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
    <>
      <h2>{COURSES}</h2>
      <div class="row">
        <button type="button" class="btn primary" disabled={props.serverDown} onClick={() => props.onGenerate()}>
          {GENERATE}
        </button>
        {props.withNewList ? <NewListButton onNewList={props.onNewList} /> : null}
      </div>
      {props.serverDown && <p class="notice">{SERVER_DOWN}</p>}
      {waitEnded ? (
        <p class="notice course-wait-ended">
          {COURSE_WAIT_COPY.line}{" "}
          <button type="button" class="btn course-check-again" onClick={() => props.onCheckAgain?.()}>
            {COURSE_WAIT_COPY.checkAgain}
          </button>
        </p>
      ) : null}
      {body}
    </>
  );
}

/** New list button: opens the New list screen. */
function NewListButton(props: { readonly onNewList?: () => void }): JSX.Element {
  return (
    <button type="button" class="btn" onClick={() => props.onNewList?.()}>
      {NEW_LIST}
    </button>
  );
}

/** Goals part markup: the courses section with Generate course; no New list button and no Lists section. */
function GoalsTab(props: CoursesTabViewProps): JSX.Element {
  return (
    <section class="courses-tab">
      <CoursesBody {...props} withNewList={false} />
    </section>
  );
}

/** Library part markup: the New list button, then the Lists section. */
function LibraryTab(props: CoursesTabViewProps): JSX.Element {
  return (
    <section class="lists-tab">
      <div class="row">
        <NewListButton onNewList={props.onNewList} />
      </div>
      <ListsSection {...props} />
    </section>
  );
}

/** Goals part alone: the courses section with Generate course, no New list button and no Lists section. */
export function renderGoalsCoursesTab(handlers: PanelHandlers, props: CoursesTabProps): HTMLElement {
  return mountPreactRoot(GoalsTab, { ...props, handlers });
}

/** Library part alone: the New list button and the Lists section. */
export function renderLibraryListsTab(handlers: PanelHandlers, props: CoursesTabProps): HTMLElement {
  return mountPreactRoot(LibraryTab, { ...props, handlers });
}
