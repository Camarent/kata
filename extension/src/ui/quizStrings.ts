/** Text of the quiz cards and panel quizzes when they have no questions to list, and of their Retry button; the mini quiz wait. */

/** Shown when the mini quiz reply holds no question for this page: says where to add the page as a quiz source. */
export const QUIZ_EMPTY_TEXT =
  "No quiz question comes from this page. Add this page as a quiz source under Settings, Allowed sources in the side panel to get questions for it.";

/** Button that marks one concept as known from the quiz result screen. */
export const QUIZ_MARK_KNOWN_LABEL = "Mark as Known";

/** Text that replaces the Mark as Known button once the concept is marked. */
export const QUIZ_MARKED_TEXT = "Marked as known.";

/** Line shown under a Mark as Known button when the send was refused. */
export const QUIZ_MARK_REFUSED_TEXT = "Could not mark this concept as known. Try again.";

/** Verdict line of a question the user got right. */
export const QUIZ_RIGHT_TEXT = "Right.";

/** Verdict line of a question the user got wrong. */
export const QUIZ_WRONG_TEXT = "Wrong.";

/** Mark on the choice that is the right answer, shown after a pick. */
export const QUIZ_RIGHT_CHOICE_TEXT = "Right answer";

/** Mark on the choice the user picked when the pick was wrong. */
export const QUIZ_PICKED_WRONG_TEXT = "Your pick, wrong";

/** Label of the button that goes on to the next question. */
export const QUIZ_NEXT_LABEL = "Next";

/** Label in front of the source address of a question. */
export const QUIZ_SOURCE_LABEL = "Source";

/** Result line of a finished run: the right answers out of the questions asked. */
export function quizResultText(right: number, total: number): string {
  return `${right} of ${total} right.`;
}

/** Label of the quiz card button that asks again for the mini quiz. */
export const QUIZ_RETRY_LABEL = "Retry";

/** How long a quiz waits for the mini quiz reply before it shows the error line with Retry. */
export const MINI_QUIZ_TIMEOUT_MS = 15_000;
