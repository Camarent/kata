import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_EXAM_RUN } from "../strings";

const [TITLE, QUESTION_OF, SOURCE, NEXT, FINISH, LEAVE, LOAD_FAILED, FOCUS_OFF] = TEXT_EXAM_RUN;

/** Position text "Question <index> of <total>" from the pinned template; throws if the template changes shape. */
export function positionText(index: number, total: number): string {
  const pattern = /\d+ of \d+$/;
  if (!pattern.test(QUESTION_OF)) throw new Error(`exam position template has no "N of M" tail: ${QUESTION_OF}`);
  return QUESTION_OF.replace(pattern, `${index} of ${total}`);
}

/** One exam state: a question, a load error, or focus mode off (the exam needs it on). */
export type ExamRunProps =
  | {
      kind: "question";
      index: number;
      total: number;
      prompt: string;
      choices: string[];
      selected: number | null;
      last: boolean;
    }
  | { kind: "error" }
  | { kind: "focus-off" };

/** Callbacks of the exam run screen. The screen writes no marks; the result screen does, on confirm. */
export interface ExamRunHandlers {
  onAnswer(choice: number): void;
  onNext(): void;
  onFinish(): void;
  onLeave(): void;
}

/** The body under the title: the question with its choices and Next or Finish, or one status line. */
function ExamRunBody({ props, handlers }: { props: ExamRunProps; handlers: ExamRunHandlers }): JSX.Element {
  if (props.kind === "error") return <p class="exam-error">{LOAD_FAILED}</p>;
  if (props.kind === "focus-off") return <p class="exam-focus-off">{FOCUS_OFF}</p>;
  return (
    <>
      <p class="exam-position">{positionText(props.index, props.total)}</p>
      <p class="exam-source">{SOURCE}</p>
      <p class="exam-prompt">{props.prompt}</p>
      <ol class="exam-choices">
        {props.choices.map((text, i) => (
          <li key={i}>
            <label>
              <input
                type="radio"
                name="exam-choice"
                checked={props.selected === i}
                onChange={() => handlers.onAnswer(i)}
              />
              {text}
            </label>
          </li>
        ))}
      </ol>
      {props.last ? (
        <wa-button class="btn exam-finish" type="button" onClick={() => handlers.onFinish()}>
          {FINISH}
        </wa-button>
      ) : (
        <wa-button class="btn exam-next" type="button" onClick={() => handlers.onNext()}>
          {NEXT}
        </wa-button>
      )}
    </>
  );
}

/** Exam run screen: the title, the body for the current state, and Leave exam. */
function ExamRunScreen({ props, handlers }: { props: ExamRunProps; handlers: ExamRunHandlers }): JSX.Element {
  return (
    <section class="exam-run">
      <h2>{TITLE}</h2>
      <ExamRunBody props={props} handlers={handlers} />
      <wa-button class="btn exam-leave" type="button" onClick={() => handlers.onLeave()}>
        {LEAVE}
      </wa-button>
    </section>
  );
}

/** Exam run: one question at a time with its choices, Next or Finish, and Leave exam. */
export function renderExamRun(props: ExamRunProps, handlers: ExamRunHandlers): HTMLElement {
  return mountPreact(ExamRunScreen, { props, handlers });
}
