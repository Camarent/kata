import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import type { CourseSummary } from "../../coreClient";
import { askConfirm } from "../confirm";
import { mountPreactRoot } from "../jsx/mount";
import { COURSE_VERSION_LABEL, COURSES_TAB_TEXT } from "../strings";
import { userMessage } from "../userMessage";

const COURSES = COURSES_TAB_TEXT.courses;
const NO_COURSES = COURSES_TAB_TEXT.noCourses;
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
  courses: Pick<CourseSummary, "id" | "title" | "version">[];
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
}

type CoursesTabViewProps = CoursesTabProps & { readonly handlers: PanelHandlers };

/** Courses tab markup: Generate course, the limit, the notices, then one wa-card per course. */
function CoursesTab(props: CoursesTabViewProps): JSX.Element {
  const [error, setError] = useState("");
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
        <ul class="course-list">
          {props.courses.map((course) => (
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
    </section>
  );
}

/**
 * Courses tab: the ready courses, each with Open course (handlers.onOpenCourse) and Delete (confirmed,
 * then handlers.onDeleteCourse), and Generate course.
 * With no courses the tab shows the empty text; with a failed load it shows the could-not-load text.
 */
export function renderCoursesTab(handlers: PanelHandlers, props: CoursesTabProps): HTMLElement {
  return mountPreactRoot(CoursesTab,{ ...props, handlers });
}
