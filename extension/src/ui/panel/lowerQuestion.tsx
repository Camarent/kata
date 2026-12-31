import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import type { OpenQuestion } from "../../coreClientLearningRecord";
import { Btn } from "../jsx/Btn";
import { LOWER_QUESTION_COPY } from "../strings";
import { kindWord } from "./conceptEvidence";

/** Props of the lowering card: the open questions, the last refused answer's message, and the answer handler. */
interface LowerQuestionProps {
  /** Open lower questions; the card shows the oldest one and counts the rest. An empty list shows nothing. */
  readonly questions: readonly OpenQuestion[];
  /** The message of the last refused answer; the question stays open. */
  readonly error?: string;
  /** Answers the shown question: true moves the concept to Learning, false keeps it Known. */
  readonly onAnswer?: (questionId: number, lower: boolean) => Promise<void>;
}

/** The failed-check line: the kind's plain word, or the general line when the kind has no word. */
function failedLine(kind: string): string {
  const word = kindWord(kind);
  return word === undefined ? LOWER_QUESTION_COPY.failedAnswer : LOWER_QUESTION_COPY.failedIn(word);
}

/** Oldest question first, by its time. */
function oldestFirst(questions: readonly OpenQuestion[]): OpenQuestion[] {
  return [...questions].sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

/**
 * The card above the Today suggestion for a Known concept whose answer failed. The concept name is its heading;
 * the question and the given answer show when the failure had question text, else only the detail line does.
 * Both buttons are disabled while one answer call runs.
 */
export function LowerQuestionCard({ questions, error, onAnswer }: LowerQuestionProps): JSX.Element | null {
  const [pendingId, setPendingId] = useState<number | null>(null);
  /** Set at once on a press, so a second press before the re-render sends nothing. */
  const callRunning = useRef(false);
  const ordered = oldestFirst(questions);
  const question = ordered[0];
  if (question === undefined) return null;

  const answer = async (lower: boolean): Promise<void> => {
    if (onAnswer === undefined || callRunning.current) return;
    callRunning.current = true;
    setPendingId(question.id);
    try {
      await onAnswer(question.id, lower);
    } finally {
      callRunning.current = false;
      setPendingId(null);
    }
  };

  const rest = ordered.length - 1;
  return (
    <section class="lower-question">
      <h3>{question.label}</h3>
      <p>{LOWER_QUESTION_COPY.markedKnown}</p>
      <p>{failedLine(question.kind)}</p>
      {question.detail === "" ? null : <p>{question.detail}</p>}
      {question.asked === "" ? null : (
        <p>
          <span class="lower-question-label">{LOWER_QUESTION_COPY.question}: </span>
          {question.asked}
        </p>
      )}
      {question.asked === "" ? null : (
        <p>
          <span class="lower-question-label">{LOWER_QUESTION_COPY.yourAnswer}: </span>
          {question.answer}
        </p>
      )}
      {error === undefined ? null : (
        <p class="lower-question-error" role="alert">
          {error}
        </p>
      )}
      <div class="lower-question-actions">
        <Btn
          label={LOWER_QUESTION_COPY.moveToLearning}
          onClick={() => void answer(true)}
          disabled={pendingId !== null}
        />
        <Btn
          label={LOWER_QUESTION_COPY.keepAsKnown}
          onClick={() => void answer(false)}
          disabled={pendingId !== null}
        />
      </div>
      {rest > 0 ? <p class="lower-question-rest">{LOWER_QUESTION_COPY.more(rest)}</p> : null}
    </section>
  );
}
