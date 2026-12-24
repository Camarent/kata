/**
 * Floating card, quiz screen: the page's mini quiz, up to CARD_QUIZ_MAX_QUESTIONS prefilled questions
 * from the core (`GET /quiz/mini` through `panel:miniQuiz`), drawn into the card shadow root on the
 * page. Text comes from TEXT_CARD_MAIN and QUIZ_RUN_TEXT.
 */
import { QUIZ_RUN_TEXT, TEXT_CARD_MAIN } from "../strings";
import type { JSX } from "preact";
import { Btn } from "../jsx/Btn";
import type { MiniQuestion } from "../../coreClientTypes";
import { QUIZ_EMPTY_TEXT, QUIZ_RETRY_LABEL } from "../quizStrings";

const TITLE = TEXT_CARD_MAIN[7];
const { stop: STOP, error: ERROR, loading: LOADING } = QUIZ_RUN_TEXT;

/** Most questions the on-page quiz card lists. */
const CARD_QUIZ_MAX_QUESTIONS = 5;

/**
 * Where the on-page quiz stands: `ready` carries the questions to list; `empty` means the reply had
 * none; `error` means the reply was refused, did not arrive in time, or was not a list.
 */
export type QuizStatus =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "empty" }
  | { kind: "ready"; questions: MiniQuestion[] };

/** Callbacks of the quiz card. */
interface CardQuizActions {
  onStop(): void;
  onRetry(): void;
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
  else {
    body = (
      <ol class="quiz-questions">
        {status.questions.slice(0, CARD_QUIZ_MAX_QUESTIONS).map((question) => (
          <li class="quiz-question" key={question.id}>
            <p class="question">{question.question}</p>
            <ul class="quiz-choices">
              {question.choices.map((choice, i) => (
                <li class="quiz-choice" key={i}>
                  {choice}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ol>
    );
  }
  return (
    <div class="card card-quiz">
      <h2>{TITLE}</h2>
      {body}
      {status.kind === "error" || status.kind === "empty" ? (
        <Btn label={QUIZ_RETRY_LABEL} onClick={actions.onRetry} cls="retry" />
      ) : null}
      <Btn label={STOP} onClick={actions.onStop} cls="stop" />
    </div>
  );
}
