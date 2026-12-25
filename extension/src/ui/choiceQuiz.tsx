/**
 * The on-page quiz run drawn into the card: the question with its choice buttons, then the verdict
 * with the quote and source, then the result screen with one Mark as Known button per concept the
 * answers named. The calls arrive as arguments; the card keeps the run.
 */
import type { JSX } from "preact";
import { Btn } from "./jsx/Btn";
import {
  currentQuestion,
  isFinished,
  markOf,
  type ChoiceRun,
  type RunPhase,
} from "./choiceQuizRun";
import type { MiniQuizAnswerOut } from "../coreClientTracks";
import {
  QUIZ_MARKED_TEXT,
  QUIZ_MARK_KNOWN_LABEL,
  QUIZ_MARK_REFUSED_TEXT,
  QUIZ_NEXT_LABEL,
  QUIZ_PICKED_WRONG_TEXT,
  QUIZ_RIGHT_CHOICE_TEXT,
  QUIZ_RIGHT_TEXT,
  QUIZ_SOURCE_LABEL,
  QUIZ_WRONG_TEXT,
  quizResultText,
} from "./quizStrings";

/** Calls of the quiz run; the card sends them and redraws the run it keeps. */
export interface ChoiceQuizActions {
  onChoose(choice: number): void;
  onNext(): void;
  onMarkKnown(conceptId: number): void;
}

/** The quiz run as a Preact component. */
export function ChoiceQuiz({
  run,
  actions,
}: {
  run: ChoiceRun;
  actions: ChoiceQuizActions;
}): JSX.Element {
  const question = currentQuestion(run);
  if (question === undefined || isFinished(run)) {
    return <QuizResult run={run} onMarkKnown={actions.onMarkKnown} />;
  }
  const phase = run.phase;
  const open = phase.kind === "choosing" || phase.kind === "failed";
  return (
    <div class="quiz-run">
      <p class="question">{question.question}</p>
      <ol class="quiz-choices">
        {question.choices.map((text, i) => (
          <li class="quiz-choice" key={i}>
            <Btn label={text} onClick={() => actions.onChoose(i)} disabled={!open} />
            {choiceMark(i, phase)}
          </li>
        ))}
      </ol>
      {phase.kind === "failed" ? <p class="quiz-status err">{phase.message}</p> : null}
      {phase.kind === "answered" ? (
        <Verdict answer={phase.answer} sourceUrl={question.source_url} onNext={actions.onNext} />
      ) : null}
    </div>
  );
}

/** Text that marks a choice after a pick: the right answer, and a wrong pick. Empty before the answer. */
function choiceMark(index: number, phase: RunPhase): JSX.Element | null {
  if (phase.kind !== "answered") return null;
  const { answer, choice } = phase;
  if (answer.right_index === index) return <span class="quiz-mark right">{QUIZ_RIGHT_CHOICE_TEXT}</span>;
  if (choice === index && !answer.correct) return <span class="quiz-mark wrong">{QUIZ_PICKED_WRONG_TEXT}</span>;
  return null;
}

/** Verdict of one answered question with its quote and source, and the button to the next question. */
function Verdict({
  answer,
  sourceUrl,
  onNext,
}: {
  answer: MiniQuizAnswerOut;
  sourceUrl: string;
  onNext(): void;
}): JSX.Element {
  return (
    <div class="quiz-verdict">
      <p class={answer.correct ? "quiz-result ok" : "quiz-result err"}>
        {answer.correct ? QUIZ_RIGHT_TEXT : QUIZ_WRONG_TEXT}
      </p>
      {answer.quote ? <blockquote class="quiz-quote">{answer.quote}</blockquote> : null}
      <p class="quiz-source">
        {QUIZ_SOURCE_LABEL}: {sourceUrl}
      </p>
      <Btn label={QUIZ_NEXT_LABEL} onClick={onNext} cls="next" />
    </div>
  );
}

/** Result screen: the right count and one Mark as Known for each concept the answers named. */
function QuizResult({
  run,
  onMarkKnown,
}: {
  run: ChoiceRun;
  onMarkKnown(conceptId: number): void;
}): JSX.Element {
  return (
    <div class="quiz-result-screen">
      <p class="quiz-score">{quizResultText(run.right, run.questions.length)}</p>
      <ul class="quiz-concepts">
        {run.concepts.map((concept) => {
          const mark = markOf(run, concept.id);
          return (
            <li class="quiz-concept" key={concept.id}>
              <span>{concept.label}</span>
              {mark.kind === "marked" ? (
                <span class="quiz-mark">{QUIZ_MARKED_TEXT}</span>
              ) : (
                <Btn
                  label={QUIZ_MARK_KNOWN_LABEL}
                  onClick={() => onMarkKnown(concept.id)}
                  disabled={mark.kind === "sending"}
                />
              )}
              {mark.kind === "refused" ? <span class="quiz-status err">{QUIZ_MARK_REFUSED_TEXT}</span> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
