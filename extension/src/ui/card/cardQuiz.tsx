/**
 * Floating card, quiz screen: the page's mini quiz run (up to CARD_QUIZ_MAX_QUESTIONS questions from
 * the core, `GET /quiz/mini` through `panel:miniQuiz`), drawn into the card shadow root on the page.
 * Text comes from TEXT_CARD_MAIN, QUIZ_RUN_TEXT and quizStrings.
 */
import { QUIZ_RUN_TEXT, TEXT_CARD_MAIN } from "../strings";
import type { JSX } from "preact";
import { Btn } from "../jsx/Btn";
import type { ChoiceRun } from "../choiceQuizRun";
import { ChoiceQuiz, type ChoiceQuizActions } from "../choiceQuiz";
import { QUIZ_EMPTY_TEXT, QUIZ_RETRY_LABEL } from "../quizStrings";

const TITLE = TEXT_CARD_MAIN[7];
/** The header cross label, the same as the main card's. */
const COLLAPSE = TEXT_CARD_MAIN[10];
const { stop: STOP, error: ERROR, loading: LOADING } = QUIZ_RUN_TEXT;

/** Most questions the on-page quiz card asks. */
export const CARD_QUIZ_MAX_QUESTIONS = 5;

/**
 * Where the on-page quiz stands: `ready` carries the run to show; `empty` means the reply had
 * none; `error` means the reply was refused, did not arrive in time, or was not a list.
 */
export type QuizStatus =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "empty" }
  | { kind: "ready"; run: ChoiceRun };

/** Callbacks of the quiz card: stop and retry, and the calls of the run. */
interface CardQuizActions extends ChoiceQuizActions {
  onStop(): void;
  onRetry(): void;
  /** Closes the card: the same path as the main card's cross. */
  onCollapse(): void;
}

/** The quiz card as a Preact component. */
export function CardQuiz({
  status,
  actions,
}: {
  status: QuizStatus;
  actions: CardQuizActions;
}): JSX.Element {
  let body: JSX.Element;
  if (status.kind === "loading") body = <p class="quiz-status">{LOADING}</p>;
  else if (status.kind === "error") body = <p class="quiz-status">{ERROR}</p>;
  else if (status.kind === "empty")
    body = <p class="quiz-status">{QUIZ_EMPTY_TEXT}</p>;
  else body = <ChoiceQuiz run={status.run} actions={actions} />;
  return (
    <div class="card card-quiz">
      <div class="card-head">
        <h2>{TITLE}</h2>
        <button type="button" class="x" aria-label={COLLAPSE} onClick={() => actions.onCollapse()}>
          ×
        </button>
      </div>
      {body}
      {status.kind === "error" || status.kind === "empty" ? (
        <Btn label={QUIZ_RETRY_LABEL} onClick={actions.onRetry} cls="retry" />
      ) : null}
      <Btn label={STOP} onClick={actions.onStop} cls="stop" />
    </div>
  );
}
