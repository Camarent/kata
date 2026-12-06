import { el } from "./ui/dom";
import { REVIEW_QUIZ_EMPTY } from "./ui/strings";
import type { QuizRunActions, QuizRunProps } from "./ui/panel/quizRun";
import { routeScreen } from "./ui/panel/router";
import type { ReviewQuizRun } from "./sidepanelState";

/** Quiz me run on the Review tab: the quiz-run screen with the loaded questions, or the plain no-questions line. */
export function renderReviewQuiz(run: ReviewQuizRun, quizRun: QuizRunActions): HTMLElement {
  if (run.status === "empty") return el("p", REVIEW_QUIZ_EMPTY, "quiz-empty");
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
      : { state: run.status === "error" ? "error" : "loading", index: 0, total: 0 };
  return routeScreen("quiz-run", props, quizRun);
}
