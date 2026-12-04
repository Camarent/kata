import type { JSX } from "preact";
import { flushSync } from "preact/compat";
import { useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import type { CourseSummary } from "../../coreClient";
import { CoreOfflineError } from "../../coreClient";
import { mountPreactRoot } from "../jsx/mount";
import { COURSE_DETAIL_TEXT, COURSE_GENERATE_TEXT, COURSE_REGENERATE_TEXT, COURSE_VERSION_LABEL } from "../strings";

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

/** Props of the course preview: the course and the two screen exits. */
export interface CourseDetailProps {
  course: CourseSummary;
  loadFailed: boolean;
  onBack: () => void;
  onRegenerate: () => void;
}

type CourseDetailViewProps = CourseDetailProps & { readonly handlers: PanelHandlers };

/** Course preview markup: a wa-card with the title, version and start note, then the action buttons. */
function CourseDetail(props: CourseDetailViewProps): JSX.Element {
  const { course, loadFailed, handlers } = props;
  return (
    <section class="course-detail">
      <h2>{PREVIEW}</h2>
      {loadFailed ? (
        <p class="error">{LOAD_FAILED}</p>
      ) : (
        <wa-card class="course-card">
          <h3>{course.title}</h3>
          <p class="course-version">{`${COURSE_VERSION_LABEL} ${course.version}`}</p>
          <p>{START_NOTE}</p>
        </wa-card>
      )}
      <button
        type="button"
        class="btn"
        disabled={loadFailed}
        onClick={() => void handlers.onOpenCourse(course.id)}
      >
        {OPEN_PAGE}
      </button>
      {/* Start and exam have no core route yet (task-14 rework item 3): shown disabled. */}
      <button type="button" class="btn" disabled>
        {CHANGE_START}
      </button>
      <button type="button" class="btn" disabled>
        {START_EXAM}
      </button>
      <button type="button" class="btn" disabled={loadFailed} onClick={() => props.onRegenerate()}>
        {REGENERATE}
      </button>
      <button type="button" class="btn" onClick={() => props.onBack()}>
        {BACK}
      </button>
    </section>
  );
}

/**
 * Course preview: title, the learning-start note, Open course page (handlers.onOpenCourse),
 * Regenerate and Back. A failed load shows the could-not-load text in place of the details.
 */
export function renderCourseDetail(handlers: PanelHandlers, props: CourseDetailProps): HTMLElement {
  return mountPreactRoot(CourseDetail,{ ...props, handlers });
}

/** Props of the regenerate screen: the course to rebuild, the Cancel exit and the success exit. */
export interface CourseRegenerateProps {
  course: CourseSummary;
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
