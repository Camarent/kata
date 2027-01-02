import type { JSX } from "preact";
import { flushSync } from "preact/compat";
import { useRef, useState } from "preact/hooks";
import { CoreHttpError } from "../../coreClientErrors";
import type { CheckAnswerOut, PathOut } from "../../coreClientPath";
import { askConfirm } from "../confirm";
import { COURSE_ACTION_TEXT } from "../courseStrings";
import { mountPreactRoot } from "../jsx/mount";
import { COURSES_TAB_TEXT } from "../strings";
import { failureMessage } from "../failureMessages";
import { userMessage } from "../userMessage";
import { LessonCheck } from "./lessonCheck";
import { PATH_COPY } from "./pathCopy";

/** Props of the lessons screen: the path as the core sent it, and whether the core is down. */
export interface PathLessonsProps {
  path: PathOut;
  serverDown: boolean;
}

/** What the lessons screen calls. Each call rejects on a refusal or a failure; the screen shows why. */
export interface PathLessonsHandlers {
  onOpenLesson: (lessonId: number) => Promise<PathOut>;
  /** Opens the course site for the lesson; rejects when the open is refused or fails, and the screen shows why. */
  onReadLesson: (lessonId: number) => Promise<void>;
  onAnswer: (lessonId: number, question: number, choice: number) => Promise<CheckAnswerOut>;
  onOpenCourse: (courseId: number) => Promise<void>;
  onEditOutline: () => void;
  onRemove: (courseId: number) => Promise<void>;
}

type PathLesson = PathOut["lessons"][number];

/** Lesson states the row words come from; a state the copy does not name shows the core's own word. */
const STATE_WORDS: Readonly<Record<string, string>> = PATH_COPY.lessons.states;

/** Whether a code is one of the 409 refusals that have their own copy in PATH_COPY.refusals. */
function isRefusalCode(code: string): code is keyof typeof PATH_COPY.refusals {
  return Object.hasOwn(PATH_COPY.refusals, code);
}

/** Refusal copy for a 409 with a known refusal code; undefined for any other error. */
function refusalText(err: unknown): string | undefined {
  if (!(err instanceof CoreHttpError) || err.status !== 409 || err.code === undefined) return undefined;
  return isRefusalCode(err.code) ? PATH_COPY.refusals[err.code] : undefined;
}

/** Text of a refused or failed call: the refusal copy for a known 409, else the user message of the error. */
function callFailureText(err: unknown): string {
  return refusalText(err) ?? userMessage(err);
}

/** Whether the lesson's check is on screen: a written lesson (ready), or one answered (done). */
function hasCheck(lesson: PathLesson): boolean {
  return lesson.status === "ready" || lesson.status === "done";
}

type LessonsViewProps = PathLessonsProps & { readonly handlers: PathLessonsHandlers };

/** Lessons screen: a row per lesson with its number, title, concept states and state in words, then its action. */
function PathLessons(props: LessonsViewProps): JSX.Element {
  const { handlers } = props;
  // The path the screen shows: what the last open or answer call returned, until the panel passes another path
  // (the poll redraws this kept component with a new one).
  const [own, setOwn] = useState({ from: props.path, path: props.path });
  const path = own.from === props.path ? own.path : props.path;
  const setPath = (next: PathOut): void => setOwn({ from: props.path, path: next });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const screen = useRef<HTMLElement>(null);
  // True while a confirm box is open: a second Remove click must not open another one.
  const confirming = useRef(false);

  // One call at a time: the buttons are off while it runs; a failure shows its message.
  const runCall = async (call: () => Promise<void>): Promise<void> => {
    setError("");
    // flushSync: the buttons are off at once, before the call settles.
    flushSync(() => setBusy(true));
    try {
      await call();
    } catch (err) {
      setError(callFailureText(err));
    } finally {
      setBusy(false);
    }
  };

  const openLesson = (lessonId: number): void =>
    void runCall(async () => {
      setPath(await handlers.onOpenLesson(lessonId));
    });

  const answer = (lessonId: number, question: number, choice: number): void =>
    void runCall(async () => {
      const result = await handlers.onAnswer(lessonId, question, choice);
      setPath(result.path);
    });

  // Start exam and Read on the course site: a refused or failed open shows its line in the alert; with the core down, Read says so.
  const courseAction = async (call: () => Promise<void>): Promise<void> => {
    setActionError("");
    try {
      await call();
    } catch (err) {
      const notReady = err instanceof Error && err.message === COURSES_TAB_TEXT.notPublished;
      setActionError(notReady ? COURSE_ACTION_TEXT.notReady : userMessage(err));
    }
  };

  const openCourse = (): Promise<void> => courseAction(() => handlers.onOpenCourse(path.course_id));

  const readLesson = (lessonId: number): Promise<void> => {
    if (props.serverDown) {
      setActionError(PATH_COPY.serverDown);
      return Promise.resolve();
    }
    return courseAction(() => handlers.onReadLesson(lessonId));
  };

  const remove = async (): Promise<void> => {
    const host = screen.current;
    if (host === null || confirming.current) return;
    confirming.current = true;
    let ok: boolean;
    try {
      ok = await askConfirm(host, { message: PATH_COPY.lessons.removeQuestion, confirmLabel: PATH_COPY.lessons.removeConfirm });
    } finally {
      confirming.current = false;
    }
    if (!ok) return;
    await runCall(() => handlers.onRemove(path.course_id));
  };

  const callsOff = busy || props.serverDown;
  const isPublished = path.publish_state === "ready";
  const isPublishFailed = path.publish_state === "failed";
  return (
    <section class="path-lessons" ref={screen}>
      <h2>{PATH_COPY.lessons.heading}</h2>
      <ol class="path-outline-rows">
        {path.lessons.map((lesson, index) => {
          const isNext = lesson.id === path.next_lesson_id;
          const readable = lesson.status === "ready" || lesson.status === "done";
          return (
            <li class="path-lesson-row" key={lesson.id} aria-current={isNext ? "step" : undefined}>
              <div class="path-lesson-title">
                <span>{`${index + 1}.`}</span>
                <span class="path-lesson-name">{lesson.title}</span>
                <span class="path-status" data-status={lesson.status}>
                  {STATE_WORDS[lesson.status] ?? lesson.status}
                </span>
                {isNext && <span class="path-next">{PATH_COPY.lessons.next}</span>}
                <ul class="path-concepts">
                  {lesson.concepts.map((concept) => (
                    <li key={concept.id}>{`${concept.label}: ${concept.state}`}</li>
                  ))}
                </ul>
                {failureLine(lesson)}
              </div>
              {lesson.status === "planned" && (
                <button type="button" class="btn" disabled={callsOff} onClick={() => openLesson(lesson.id)}>
                  {PATH_COPY.lessons.openLesson}
                </button>
              )}
              {lesson.status === "failed" && (
                <button type="button" class="btn" disabled={callsOff} onClick={() => openLesson(lesson.id)}>
                  {PATH_COPY.lessons.tryAgain}
                </button>
              )}
              {readable && (
                <button
                  type="button"
                  class="btn"
                  disabled={path.open_url === null}
                  onClick={() => void readLesson(lesson.id)}
                >
                  {PATH_COPY.lessons.readLesson}
                </button>
              )}
              {readable && path.open_url === null && (
                <p class="path-outline-notice">
                  {isPublishFailed ? PATH_COPY.lessons.publishFailed : PATH_COPY.lessons.notOnSite}
                </p>
              )}
              {hasCheck(lesson) && (
                <LessonCheck
                  lessonId={lesson.id}
                  checks={lesson.check}
                  knownConceptIds={lesson.concepts.filter((concept) => concept.state === "known").map((concept) => concept.id)}
                  off={callsOff}
                  onAnswer={(question, choice) => answer(lesson.id, question, choice)}
                />
              )}
            </li>
          );
        })}
      </ol>
      <p class="path-error" role="alert">
        {error}
      </p>
      <div class="path-outline-actions">
        <button type="button" class="btn" disabled={busy} onClick={() => handlers.onEditOutline()}>
          {PATH_COPY.lessons.editOutline}
        </button>
        {isPublished && (
          <button type="button" class="btn" onClick={() => void openCourse()}>
            {PATH_COPY.lessons.startExam}
          </button>
        )}
        <button type="button" class="btn delete" disabled={busy} onClick={() => void remove()}>
          {PATH_COPY.lessons.removeCourse}
        </button>
      </div>
      {actionError !== "" && (
        <p class="path-error" role="alert">
          {actionError}
        </p>
      )}
      {props.serverDown && <p class="path-outline-notice">{PATH_COPY.serverDown}</p>}
    </section>
  );
}

/** The failure line of a lesson that could not be written: the copy of its error code. */
function failureLine(lesson: PathLesson): JSX.Element | null {
  if (lesson.status !== "failed") return null;
  // A failed lesson with no error code gets the unknown-failure copy (failureMessage falls back to it).
  return <p class="path-error">{failureMessage(lesson.error ?? "unknown").message}</p>;
}

/**
 * Lessons of a path: a row per lesson with its number, title, concept states and its state in words, the next
 * lesson marked as next, then Open lesson (planned), Try again (failed) or Read on the course site (ready or done;
 * off without an open link, with a line saying why). A ready or done lesson shows its check. Edit outline,
 * Remove course (behind a confirm) and, for a published path, Start exam (onOpenCourse, the exam runs on the
 * course page) sit under the rows. A refused or failed call shows its message in an alert. While a call runs
 * the buttons are off; serverDown turns Open lesson, Try again and Answer off and says why.
 * Each open or answer call replaces the shown path with what the core returns; a redraw with another path
 * replaces it too.
 */
export function renderPathLessons(props: PathLessonsProps, handlers: PathLessonsHandlers): HTMLElement {
  return mountPreactRoot(PathLessons, { ...props, handlers });
}
