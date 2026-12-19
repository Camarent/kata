import type { JSX } from "preact";
import { flushSync } from "preact/compat";
import { useRef, useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import type { NamedList } from "../../coreClientTypes";
import { CoreHttpError, CoreOfflineError, CoreTimeoutError, CoreUnreachableError } from "../../coreClient";
import { mountPreactRoot } from "../jsx/mount";
import { failureMessage } from "../failureMessages";
import { userMessage } from "../userMessage";
import { STRIP_PENDING_COPY, TEXT_COURSE_GENERATE } from "../strings";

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
  LIST_LABEL,
  NO_LIST,
] = TEXT_COURSE_GENERATE;

/**
 * Props of the generate screen: whether the core is down, the user's lists for the List select,
 * and how to leave the screen.
 */
interface CourseGenerateProps {
  serverDown: boolean;
  /** The named lists the List select offers; unset in tests that draw the screen without lists. */
  lists?: readonly NamedList[];
  onCancel: () => void;
  /** Called after the course is queued; the caller leaves the screen. */
  onDone: () => void;
}

type CourseGenerateViewProps = CourseGenerateProps & { readonly handlers: PanelHandlers };

/** Generate-course form markup: the notes, the disabled exam option, the title input and the buttons. */
function CourseGenerate(props: CourseGenerateViewProps): JSX.Element {
  const { handlers } = props;
  const titleInput = useRef<HTMLInputElement>(null);
  const listSelect = useRef<HTMLSelectElement>(null);
  const [error, setError] = useState("");
  const [details, setDetails] = useState("");
  const [generating, setGenerating] = useState(false);
  const submit = async (event: Event): Promise<void> => {
    event.preventDefault();
    setError("");
    setDetails("");
    const value = (titleInput.current?.value ?? "").trim();
    if (value === "") {
      setError(NO_TITLE);
      return;
    }
    // flushSync: the button shows Generating... and is disabled at once, before the request settles.
    // The List select value is "" for no list; a chosen list passes its id as the second argument.
    const listValue = listSelect.current?.value ?? "";
    flushSync(() => setGenerating(true));
    try {
      if (listValue === "") await handlers.onCreateCourse(value);
      else await handlers.onCreateCourse(value, Number(listValue));
    } catch (err) {
      if (err instanceof CoreOfflineError) {
        setError(SERVER_DOWN);
      } else if (err instanceof CoreHttpError && err.code !== undefined) {
        // The core's failure code maps to table copy; its Details disclosure shows the code.
        const failure = failureMessage(err.code);
        setError(failure.message);
        setDetails(failure.details);
      } else if (err instanceof CoreHttpError || err instanceof CoreTimeoutError || err instanceof CoreUnreachableError) {
        // No failure code: the status or the network kind maps to table copy, as in the other save failures.
        setError(userMessage(err));
      } else {
        setError(FAILED);
      }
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
      {/* The exam option is shown but disabled: the create request has no exam field yet. */}
      <label class="course-exam">
        <input type="checkbox" disabled />
        {ADD_EXAM}
      </label>
      <p>{EXAM_NOTE}</p>
      <label class="course-title">
        {HEADING}
        <input ref={titleInput} name="title" type="text" aria-label={HEADING} />
      </label>
      <label class="course-list">
        {LIST_LABEL}
        <select ref={listSelect} name="list">
          <option value="">{NO_LIST}</option>
          {(props.lists ?? []).map((list) => (
            <option key={list.id} value={String(list.id)}>
              {list.name}
            </option>
          ))}
        </select>
      </label>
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
      {details !== "" && (
        <details class="generate-failed-details">
          <summary>{STRIP_PENDING_COPY.details}</summary>
          <pre>{details}</pre>
        </details>
      )}
    </form>
  );
}

/**
 * Generate-course form: a title, a List select (No list, or one of the user's lists), the notes on which
 * concepts go in, and Generate. An empty title is refused before the request ("Give the course a title.").
 * While onCreateCourse runs the button shows "Generating..." and is disabled; on success onDone runs.
 * A rejected request shows "Server down. Generate course is off." when the core is offline, else the
 * could-not-generate text.
 */
export function renderCourseGenerate(handlers: PanelHandlers, props: CourseGenerateProps): HTMLElement {
  return mountPreactRoot(CourseGenerate,{ ...props, handlers });
}
