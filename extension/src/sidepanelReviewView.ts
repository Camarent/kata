import type { QuizRunActions, QuizRunProps } from "./ui/panel/quizRun";
import { routeScreen } from "./ui/panel/router";
import type { ReviewQuizRun } from "./sidepanelState";

/** Quiz run on the Review tab and the track detail: the quiz-run screen with the loaded questions, or its empty, error or loading line. */
export function renderReviewQuiz(run: ReviewQuizRun, quizRun: QuizRunActions): HTMLElement {
  const question = run.questions[run.index];
  const props: QuizRunProps =
    run.status === "ready" && question !== undefined
      ? {
          state: "ready",
          question: { text: question.question, choices: question.choices, quote: "" },
          index: run.index + 1,
          total: run.questions.length,
          sourceLabel: question.source_url,
        }
      : { state: run.status === "ready" ? "loading" : run.status, index: 0, total: 0 };
  return routeScreen("quiz-run", props, quizRun);
}
