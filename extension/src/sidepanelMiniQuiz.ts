import type { MiniQuestion } from "./coreClientTypes";
import type { PanelMessage } from "./messages";
import type { ReviewQuizRun, PanelState } from "./sidepanelState";
import { MINI_QUIZ_TIMEOUT_MS } from "./ui/quizStrings";

/**
 * Loads the mini quiz into the quiz run, for the Review tab and the track quiz alike (same message, same run).
 * The run object is the token: a reply, or the timeout, counts only while it is still the open run, so a
 * Stop, a Retry or a second Quiz press makes a late reply change nothing.
 */
export async function loadMiniQuiz(
  state: PanelState,
  send: <T>(message: PanelMessage) => Promise<T>,
  draw: () => void,
): Promise<void> {
  const loading: ReviewQuizRun = { status: "loading", questions: [], index: 0 };
  state.reviewQuiz = loading;
  draw();
  const settle = (next: ReviewQuizRun): void => {
    clearTimeout(timer);
    if (state.reviewQuiz !== loading) return;
    state.reviewQuiz = next;
    draw();
  };
  const timer = setTimeout(
    () => settle({ status: "error", questions: [], index: 0 }),
    MINI_QUIZ_TIMEOUT_MS,
  );
  try {
    const questions = await send<MiniQuestion[]>({ type: "panel:miniQuiz" });
    settle(
      questions.length === 0
        ? { status: "empty", questions: [], index: 0 }
        : { status: "ready", questions, index: 0 },
    );
  } catch {
    settle({ status: "error", questions: [], index: 0 });
  }
}
