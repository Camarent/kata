import type { JSX } from "preact";
import type { MatchAnswer } from "../../coreClientMatch";
import type { MatchQuestion, MergeReason } from "../../coreClientTypes";
import { Btn } from "../jsx/Btn";
import { TEXT_MATCH } from "../strings";

/** The question text for one open match question: the quoted form when the question has a quote, the bare form otherwise. */
function matchQuestionText(question: MatchQuestion): string {
  // Replacer functions: a string replacement would read `$&`, `$$` and similar in the quote or the answer.
  if (question.quote === null) return TEXT_MATCH.questionBare.replace("{answer}", () => question.answer);
  return TEXT_MATCH.questionQuoted.replace("{answer}", () => question.answer).replace("{quote}", () => question.quote ?? "");
}

/** One open match question with the accept and reject buttons; each click reports its answer once. */
export function MatchQuestionCard({
  question,
  onAnswer,
}: {
  question: MatchQuestion;
  onAnswer: (answer: MatchAnswer) => void;
}): JSX.Element {
  return (
    <div class="match-question">
      <p class="match-question-text">{matchQuestionText(question)}</p>
      <Btn label={TEXT_MATCH.accept} cls="primary" onClick={() => onAnswer("accept")} />
      <Btn label={TEXT_MATCH.reject} onClick={() => onAnswer("reject")} />
    </div>
  );
}

/** The match block of the scan tab: every open question, then every merge detail with its Undo button. */
export function MatchSection({
  questions,
  merges,
  onAnswer,
  onUndo,
}: {
  questions: readonly MatchQuestion[];
  merges: readonly MergeReason[];
  onAnswer: (questionId: number, answer: MatchAnswer) => void;
  onUndo: (mergeId: number) => void;
}): JSX.Element {
  return (
    <section class="match-section">
      {questions.map((question) => (
        <MatchQuestionCard key={question.id} question={question} onAnswer={(answer) => onAnswer(question.id, answer)} />
      ))}
      {merges.map((merge) => (
        <MergeReasonRow key={merge.id} merge={merge} onUndo={onUndo} />
      ))}
    </section>
  );
}

/** Merge detail: the quote and the model of one concept merge, with one Undo button; an undone merge shows nothing. */
export function MergeReasonRow({
  merge,
  onUndo,
}: {
  merge: MergeReason;
  onUndo: (mergeId: number) => void;
}): JSX.Element | null {
  if (merge.undone) return null;
  return (
    <div class="merge-reason">
      <p class="merge-quote">{merge.quote ?? ""}</p>
      <p class="merge-model">{merge.model ?? TEXT_MATCH.noModel}</p>
      <Btn label={TEXT_MATCH.undo} onClick={() => onUndo(merge.id)} />
    </div>
  );
}
