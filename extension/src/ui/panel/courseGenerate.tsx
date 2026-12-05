import type { JSX } from "preact";
import { flushSync } from "preact/compat";
import { useRef, useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import { CoreOfflineError } from "../../coreClient";
import { mountPreactRoot } from "../jsx/mount";
import { TEXT_COURSE_GENERATE } from "../strings";

const [
  HEADING,
  NEW_NOTE,
  KNOWN_NOTE,
  START_NOTE,
  ADD_EXAM,
  EXAM_NOTE,
  SUBMIT,
  CANCEL,
  GENERATING,
  FAILED,
  SERVER_DOWN,
  NO_TITLE,
] = TEXT_COURSE_GENERATE;

/** Props of the generate screen: whether the core is down and how to leave the screen. */
export interface CourseGenerateProps {
  serverDown: boolean;
  onCancel: () => void;
  /** Called after the course is queued; the caller leaves the screen. */
  onDone: () => void;
}

type CourseGenerateViewProps = CourseGenerateProps & { readonly handlers: PanelHandlers };

/** Generate-course form markup: the notes, the disabled exam option, the title input and the buttons. */
function CourseGenerate(props: CourseGenerateViewProps): JSX.Element {
  const { handlers } = props;
  const titleInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const submit = async (event: Event): Promise<void> => {
    event.preventDefault();
    setError("");
    const value = (titleInput.current?.value ?? "").trim();
    if (value === "") {
      setError(NO_TITLE);
      return;
    }
    // flushSync: the button shows Generating... and is disabled at once, before the request settles.
    flushSync(() => setGenerating(true));
    try {
      await handlers.onCreateCourse(value);
    } catch (err) {
      setError(err instanceof CoreOfflineError ? SERVER_DOWN : FAILED);
      setGenerating(false);
      return;
    }
    props.onDone();
  };
  return (
    <form class="course-generate" onSubmit={(event) => void submit(event)}>
      <h2>{HEADING}</h2>
      <p>{NEW_NOTE}</p>
      <p>{KNOWN_NOTE}</p>
      <p>{START_NOTE}</p>
      {/* The exam option is shown but disabled: the create request has no exam field yet (task-14 rework item 3). */}
      <label>
        <input type="checkbox" disabled />
        {ADD_EXAM}
      </label>
      <p>{EXAM_NOTE}</p>
      <input ref={titleInput} name="title" type="text" aria-label={HEADING} />
      <button type="submit" class="btn" disabled={props.serverDown || generating}>
        {generating ? GENERATING : SUBMIT}
      </button>
      <button type="button" class="btn" onClick={() => props.onCancel()}>
        {CANCEL}
      </button>
      {props.serverDown && <p class="notice">{SERVER_DOWN}</p>}
      <p class="error" role="alert">
        {error}
      </p>
    </form>
  );
}

/**
 * Generate-course form: a title, the notes on which concepts go in, and Generate. An empty title is
 * refused before the request ("Give the course a title."). While onCreateCourse runs the button shows
 * "Generating..." and is disabled; on success onDone runs. A rejected request shows "Server down.
 * Generate course is off." when the core is offline, else the could-not-generate text.
 */
export function renderCourseGenerate(handlers: PanelHandlers, props: CourseGenerateProps): HTMLElement {
  return mountPreactRoot(CourseGenerate,{ ...props, handlers });
}
