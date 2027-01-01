/**
 * One check question of a tutor turn: the question text, and while the check is open, an answer field and its
 * button. The answer field is gone while the answer is graded and once it is graded; the typed text is kept by
 * the screen (CardAssistant) so a refused or failed answer shows it again.
 */
import type { JSX } from "preact";
import { Btn } from "../jsx/Btn";

/** The turn ref_kind the core gives a tutor check question (core tutor check turn). */
export const TUTOR_CHECK_REF_KIND = "tutor_check";
const ANSWER_PLACEHOLDER = "Type your answer";
const ANSWER = "Answer";

export interface TutorCheckProps {
  readonly question: string;
  /** False while the answer is graded and once it is graded: the answer field is then not shown. */
  readonly open: boolean;
  /** The typed answer, kept by the screen. */
  readonly draft: string;
  readonly onDraft: (text: string) => void;
  readonly onSend: () => void;
}

/** A check question with its answer field while the check is open. */
export function TutorCheck({
  question,
  open,
  draft,
  onDraft,
  onSend,
}: TutorCheckProps): JSX.Element {
  return (
    <div class="tutor-check">
      <p class="assistant-turn-text">{question}</p>
      {open && (
        <div class="assistant-free-text">
          <input
            type="text"
            value={draft}
            placeholder={ANSWER_PLACEHOLDER}
            onInput={(event) => onDraft((event.target as HTMLInputElement).value)}
          />
          <Btn label={ANSWER} onClick={onSend} cls="tutor-check-send" />
        </div>
      )}
    </div>
  );
}
