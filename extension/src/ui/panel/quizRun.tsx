import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { REVIEW_QUIZ_EMPTY, TEXT_QUIZ_RUN } from "../strings";
import { QUIZ_RETRY_LABEL } from "../quizStrings";

const [COUNTER, NEXT, FINISH, STOP, SOURCE, TIER, GENERAL, ERROR, OFFLINE, LOADING] = TEXT_QUIZ_RUN;

/** The counter line: the approved inventory text with its example numbers swapped for index and total. */
function counterLine(index: number, total: number): string {
  const values = [index, total];
  let next = 0;
  return COUNTER.replace(/\d+/g, () => String(values[next++]));
}

/** One question: its text, the 3-4 choices and the grounded source quote. */
export interface QuizQuestion {
  text: string;
  choices: string[];
  quote: string;
}

/** Quiz run state: loading, empty and error show one status line; offline shows the off notice. */
type QuizRunState = "ready" | "loading" | "empty" | "error" | "offline";

/** Props of the quiz-run screen: the state, and the question shown when the state is ready. */
export interface QuizRunProps {
  state: QuizRunState;
  question?: QuizQuestion;
  index: number;
  total: number;
  /** Source label; "General reference" when the quiz has no fetched source. */
  sourceLabel?: string;
}

/** User actions of the quiz run; choosing a choice is the caller's concern. */
export interface QuizRunActions {
  onNext(): void;
  onFinish(): void;
  onStop(): void;
  /** Asks the mini quiz again; offered on the empty and error lines. */
  onRetry(): void;
}

/** The status line of a non-ready state, or null when the state shows a question. */
function statusLine(state: QuizRunState): string | null {
  switch (state) {
    case "loading":
      return LOADING;
    case "empty":
      return REVIEW_QUIZ_EMPTY;
    case "error":
      return ERROR;
    case "offline":
      return OFFLINE;
    default:
      return null;
  }
}

/** The question part of the run: counter, question text, choices, source line, quote and Next or Finish. */
function QuizQuestionView({
  question,
  props,
  actions,
}: {
  question: QuizQuestion;
  props: QuizRunProps;
  actions: QuizRunActions;
}): JSX.Element {
  const last = props.index >= props.total;
  return (
    <>
      <h2 class="counter">{counterLine(props.index, props.total)}</h2>
      <p class="question">{question.text}</p>
      <ul class="choices">
        {question.choices.map((choice, i) => (
          <li key={i} class="choice">
            {choice}
          </li>
        ))}
      </ul>
      <p class="source">{`${SOURCE} ${props.sourceLabel ?? GENERAL} · ${TIER}`}</p>
      <blockquote class="quote">{question.quote}</blockquote>
      <wa-button class="btn advance" type="button" onClick={() => (last ? actions.onFinish() : actions.onNext())}>
        {last ? FINISH : NEXT}
      </wa-button>
    </>
  );
}

/** Quiz run screen: the question or one status line, then Stop quiz. */
function QuizRunScreen({ props, actions }: { props: QuizRunProps; actions: QuizRunActions }): JSX.Element {
  const status = statusLine(props.state);
  const question = status === null ? props.question : undefined;
  return (
    <section class="quiz-run">
      {question === undefined ? (
        <p class="status">{status ?? LOADING}</p>
      ) : (
        <QuizQuestionView question={question} props={props} actions={actions} />
      )}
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
 * Quiz run: "Question i of n" with the question, its choices and the source line. Next moves on;
 * on the last question Next becomes Finish. Stop quiz always shows. Loading, error and offline
 * show one status line and no question.
 */
export function renderQuizRun(props: QuizRunProps, actions: QuizRunActions): HTMLElement {
  return mountPreact(QuizRunScreen, { props, actions });
}
