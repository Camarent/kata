import type { QuizRunActions, QuizRunProps } from "./ui/panel/quizRun";
import { routeScreen } from "./ui/panel/router";
import type { ReviewQuizRun } from "./sidepanelState";
import { REVIEW_QUIZ_EMPTY, TRACK_QUIZ_EMPTY } from "./ui/strings";

/** Quiz run on the Review tab and the track detail: the quiz-run screen with the loaded questions, or its empty, error or loading line. */
export function renderReviewQuiz(run: ReviewQuizRun, quizRun: QuizRunActions): HTMLElement {
  const emptyLine = run.scope === undefined ? REVIEW_QUIZ_EMPTY : TRACK_QUIZ_EMPTY;
  const props: QuizRunProps =
    run.status === "ready" && run.run !== undefined
      ? { state: "ready", run: run.run, emptyLine }
      : { state: run.status === "ready" ? "loading" : run.status, emptyLine };
  return routeScreen("quiz-run", props, quizRun);
}
