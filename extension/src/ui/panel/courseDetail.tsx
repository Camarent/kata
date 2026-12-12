import type { JSX } from "preact";
import { flushSync } from "preact/compat";
import { useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import type { CourseSummary } from "../../coreClient";
import { CoreOfflineError } from "../../coreClient";
import type { CourseConcept } from "../../coreClientCourses";
import { askConfirm } from "../confirm";
import { mountPreactRoot } from "../jsx/mount";
import {
  COURSE_DETAIL_TEXT,
  COURSE_GENERATE_TEXT,
  COURSE_REGENERATE_TEXT,
  COURSE_VERSION_LABEL,
  COURSES_TAB_TEXT,
  REVIEW_TEXT,
} from "../strings";

const {
  preview: PREVIEW,
  startNote: START_NOTE,
  changeStart: CHANGE_START,
  openPage: OPEN_PAGE,
  regenerate: REGENERATE,
  startExam: START_EXAM,
  back: BACK,
  loadFailed: LOAD_FAILED,
} = COURSE_DETAIL_TEXT;
const {
  heading: REGEN_HEADING,
  warning: REGEN_WARNING,
  carried: CARRIED,
  carriedNote: CARRIED_NOTE,
  new: NEW,
  newNote: NEW_NOTE,
  start: REGEN_START,
  submit: REGEN_SUBMIT,
  cancel: REGEN_CANCEL,
  failed: REGEN_FAILED,
} = COURSE_REGENERATE_TEXT;
const SERVER_DOWN_LABEL = COURSE_GENERATE_TEXT.serverDown;
const DELETE = COURSES_TAB_TEXT.deleteCourse;
const DELETE_ASK = COURSES_TAB_TEXT.deleteAsk;
const DELETE_YES = COURSES_TAB_TEXT.deleteYes;
const DELETE_FAILED = COURSES_TAB_TEXT.deleteFailed;
/** Mastery is a 0..1 fraction; the bar width and the Mastery label use percent and two decimals. */
const PERCENT_SCALE = 100;
const MASTERY_DECIMALS = 2;

// The chip words are the review rows' words; a missing concept has no chip text (the core drops it from the list).
const CHIP_TEXT: Record<CourseConcept["state"], string> = { ...REVIEW_TEXT, missing: "" };

/** Props of the course preview: the course, its concepts once loaded, and the two screen exits. */
interface CourseDetailProps {
  course: Pick<CourseSummary, "id" | "title" | "version">;
  /** Unset while the concepts load; an empty list means the course has no concepts. */
  concepts?: CourseConcept[];
  loadFailed: boolean;
  /** True when the core is down; Delete is then off. */
  serverDown?: boolean;
  onBack: () => void;
  onRegenerate: () => void;
}

type CourseDetailViewProps = CourseDetailProps & { readonly handlers: PanelHandlers };

/**
 * Asks before deleting: the confirm box opens inside the preview. A deleted course calls onDeleted (back to the
 * Courses list); a failed delete shows the error line and keeps the preview.
 */
async function confirmDelete(
  handlers: PanelHandlers,
  anchor: HTMLElement,
  courseId: number,
  setError: (text: string) => void,
  onDeleted: () => void,
): Promise<void> {
  setError("");
  const ok = await askConfirm(anchor, { message: DELETE_ASK, confirmLabel: DELETE_YES });
  if (!ok) return;
  try {
    await handlers.onDeleteCourse(courseId);
  } catch {
    setError(DELETE_FAILED);
    return;
  }
  onDeleted();
}

/** Course preview markup: a wa-card with the title, version and start note, the concept rows, then the action buttons and Delete. */
function CourseDetail(props: CourseDetailViewProps): JSX.Element {
  const { course, loadFailed, handlers } = props;
  const [error, setError] = useState("");
  let body: JSX.Element | null = null;
  if (loadFailed) {
    body = <p class="error">{LOAD_FAILED}</p>;
  } else if (props.concepts !== undefined) {
    body = (
      <ul class="course-items">
        {props.concepts.map((concept) => (
          <li key={concept.id} class="course-concept">
            <span class="label">{concept.label}</span>
            <span class={`sg ${concept.state}`}>{CHIP_TEXT[concept.state]}</span>
            <span class="bar" role="img" aria-label={`Mastery ${concept.mastery.toFixed(MASTERY_DECIMALS)}`}>
              <i style={{ width: `${Math.round(concept.mastery * PERCENT_SCALE)}%` }} />
            </span>
            {/* The start rung is stored per course; a per-concept value needs a migration, so the select is drawn disabled. */}
            <select class="start-select" disabled aria-label={CHANGE_START}>
              <option>{CHANGE_START}</option>
            </select>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <section class="course-detail">
      <h2>{PREVIEW}</h2>
      <wa-card class="course-card">
        <h3>{course.title}</h3>
        <p class="course-version">{`${COURSE_VERSION_LABEL} ${course.version}`}</p>
        <p>{START_NOTE}</p>
      </wa-card>
      {body}
      <button
        type="button"
        class="btn primary"
        disabled={loadFailed}
        onClick={() => void handlers.onOpenCourse(course.id)}
      >
        {OPEN_PAGE}
      </button>
      <button type="button" class="btn" disabled={loadFailed} onClick={() => props.onRegenerate()}>
        {REGENERATE}
      </button>
      {/* Start exam opens the course page (handlers.onOpenCourse); the exam runs there. */}
      <button type="button" class="btn" onClick={() => void handlers.onOpenCourse(course.id)}>
        {START_EXAM}
      </button>
      <button type="button" class="btn" onClick={() => props.onBack()}>
        {BACK}
      </button>
      <button
        type="button"
        class="btn"
        disabled={props.serverDown === true}
        onClick={(event) => {
          const section = event.currentTarget.closest("section");
          if (section) void confirmDelete(handlers, section, course.id, setError, props.onBack);
        }}
      >
        {DELETE}
      </button>
      {error !== "" && (
        <p class="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/**
 * Course preview: title, version, the learning-start note, one row per concept (label, state chip,
 * mastery bar, disabled start select), then Open course page and Start exam (both handlers.onOpenCourse),
 * Regenerate, Back and Delete (confirmed, then handlers.onDeleteCourse; a deleted course goes back to the list).
 * A failed load shows the could-not-load text in place of the rows.
 */
export function renderCourseDetail(handlers: PanelHandlers, props: CourseDetailProps): HTMLElement {
  return mountPreactRoot(CourseDetail,{ ...props, handlers });
}

/** Props of the regenerate screen: the course to rebuild, the Cancel exit and the success exit. */
interface CourseRegenerateProps {
  course: Pick<CourseSummary, "id" | "title" | "version">;
  onCancel: () => void;
  /** Called after the request is accepted; the caller leaves the screen. */
  onDone: () => void;
}

type CourseRegenerateViewProps = CourseRegenerateProps & { readonly handlers: PanelHandlers };

/** Regenerate form markup: the carried and new notes, Regenerate, Cancel and the error line. */
function CourseRegenerate(props: CourseRegenerateViewProps): JSX.Element {
  const { course, handlers } = props;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: Event): Promise<void> => {
    event.preventDefault();
    setError("");
    // flushSync: Regenerate is disabled at once, before the request settles.
    flushSync(() => setBusy(true));
    try {
      await handlers.onRegenerateCourse(course.id);
    } catch (err) {
      setError(err instanceof CoreOfflineError ? SERVER_DOWN_LABEL : REGEN_FAILED);
      setBusy(false);
      return;
    }
    props.onDone();
  };
  return (
    <form class="course-regenerate" onSubmit={(event) => void submit(event)}>
      <h2>{REGEN_HEADING}</h2>
      <p>{REGEN_WARNING}</p>
      <h3>{CARRIED}</h3>
      <p>{CARRIED_NOTE}</p>
      <h3>{NEW}</h3>
      <p>{NEW_NOTE}</p>
      <p>{REGEN_START}</p>
      <button type="submit" class="btn" disabled={busy}>
        {REGEN_SUBMIT}
      </button>
      <button type="button" class="btn" onClick={() => props.onCancel()}>
        {REGEN_CANCEL}
      </button>
      <p class="error" role="alert">
        {error}
      </p>
    </form>
  );
}

/**
 * Regenerate form: states that the new course is version 2, that concept states are kept and that
 * new sources add concepts. Regenerate asks the core to rebuild this course
 * (handlers.onRegenerateCourse, never onCreateCourse: the same title returns 409). A rejected request shows "Server down. Generate course is off." when the
 * core is offline, else the could-not-regenerate text.
 */
export function renderCourseRegenerate(handlers: PanelHandlers, props: CourseRegenerateProps): HTMLElement {
  return mountPreactRoot(CourseRegenerate,{ ...props, handlers });
}
