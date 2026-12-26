import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { REVIEW_QUIZ_EMPTY, TEXT_QUIZ_RUN } from "../strings";
import { QUIZ_RETRY_LABEL } from "../quizStrings";
import { ChoiceQuiz } from "../choiceQuiz";
import { isFinished, type ChoiceRun } from "../choiceQuizRun";

const [, , FINISH, STOP, , , , ERROR, OFFLINE, LOADING] = TEXT_QUIZ_RUN;

/** Quiz run state: loading, empty and error show one status line; offline shows the off notice. */
type QuizRunState = "ready" | "loading" | "empty" | "error" | "offline";

/** Props of the quiz-run screen: the state, and the run shown when the state is ready. */
export interface QuizRunProps {
  state: QuizRunState;
  /** The run as it stands: the question on screen, the pick in flight, the answers and the marks. */
  run?: ChoiceRun;
  /** The line of the empty state; the Review tab text when unset. */
  emptyLine?: string;
}

/** User actions of the quiz run: the choice quiz steps plus Stop, Retry and Finish. */
export interface QuizRunActions {
  onChoose(choice: number): void;
  onNext(): void;
  onFinish(): void;
  onStop(): void;
  /** Asks the mini quiz again; offered on the empty and error lines. */
  onRetry(): void;
  onMarkKnown(conceptId: number): void;
}

/** The status line of a non-ready state, or null when the state shows a question. */
function statusLine(props: QuizRunProps): string | null {
  switch (props.state) {
    case "loading":
      return LOADING;
    case "empty":
      return props.emptyLine ?? REVIEW_QUIZ_EMPTY;
    case "error":
      return ERROR;
    case "offline":
      return OFFLINE;
    default:
      return null;
  }
}

/** Quiz run screen: the choice quiz of the run, or one status line, then Stop quiz. */
function QuizRunScreen({ props, actions }: { props: QuizRunProps; actions: QuizRunActions }): JSX.Element {
  if (props.state === "ready" && props.run !== undefined) {
    return (
      <section class="quiz-run">
        <ChoiceQuiz run={props.run} actions={actions} />
        {isFinished(props.run) ? (
          <wa-button class="btn primary finish" type="button" onClick={() => actions.onFinish()}>
            {FINISH}
          </wa-button>
        ) : null}
        <wa-button class="btn stop" type="button" onClick={() => actions.onStop()}>
          {STOP}
        </wa-button>
      </section>
    );
  }
  return (
    <section class="quiz-run">
      <p class="status">{statusLine(props) ?? LOADING}</p>
      {props.state === "empty" || props.state === "error" ? (
        <wa-button class="btn retry" type="button" onClick={() => actions.onRetry()}>
          {QUIZ_RETRY_LABEL}
        </wa-button>
      ) : null}
      <wa-button class="btn stop" type="button" onClick={() => actions.onStop()}>
        {STOP}
      </wa-button>
    </section>
  );
}

/**
 * Quiz run: the ready state draws the choice quiz view of the run (question, choices, verdict, result);
 * loading, error and offline show one status line and no question. Stop quiz always shows, and Finish
 * shows on the result screen.
 */
export function renderQuizRun(props: QuizRunProps, actions: QuizRunActions): HTMLElement {
  return mountPreact(QuizRunScreen, { props, actions });
}
