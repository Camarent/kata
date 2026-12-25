import type { MiniQuizAnswerOut, MiniQuizScope } from "./coreClientTracks";
import type { MiniQuestion } from "./coreClientTypes";
import type { PanelMessage } from "./messages";
import type { ReviewQuizRun, PanelState } from "./sidepanelState";
import { MINI_QUIZ_TIMEOUT_MS } from "./ui/quizStrings";
import { QUIZ_RUN_TEXT } from "./ui/strings";
import {
  answered,
  answerFailed,
  choose,
  currentQuestion,
  markRefused,
  markedKnown,
  next,
  startMark,
  startRun,
  type ChoiceRun,
} from "./ui/choiceQuizRun";

/** The scope of a track quiz: the track of the open quiz screen. Undefined when no track quiz is open. */
export function openTrackScope(state: PanelState): MiniQuizScope | undefined {
  const screen = state.trackScreen;
  return screen?.kind === "quiz" ? { kind: "track", trackId: screen.trackId } : undefined;
}

/**
 * Loads the mini quiz into the quiz run, for the Review tab and the track quiz alike (same message, same run).
 * The scope is the open track for the track quiz and undefined for the Review tab. The run object is the
 * token: a reply, or the timeout, counts only while it is still the open run, so a Stop, a Retry or a second
 * Quiz press makes a late reply change nothing.
 */
export async function loadMiniQuiz(
  state: PanelState,
  send: <T>(message: PanelMessage) => Promise<T>,
  draw: () => void,
  scope?: MiniQuizScope,
): Promise<void> {
  const loading: ReviewQuizRun = { status: "loading", scope };
  state.reviewQuiz = loading;
  draw();
  const settle = (next: ReviewQuizRun): void => {
    clearTimeout(timer);
    if (state.reviewQuiz !== loading) return;
    state.reviewQuiz = { ...next, scope };
    draw();
  };
  const timer = setTimeout(() => settle({ status: "error" }), MINI_QUIZ_TIMEOUT_MS);
  try {
    const message: PanelMessage = scope === undefined ? { type: "panel:miniQuiz" } : { type: "panel:miniQuiz", scope };
    const questions = await send<MiniQuestion[]>(message);
    settle(
      questions.length === 0
        ? { status: "empty" }
        : { status: "ready", run: startRun(questions) },
    );
  } catch {
    settle({ status: "error" });
  }
}

/** Applies a reply's step to the run only while that step's pick is still the open run, so a Stop or a newer pick drops it. */
function settleRun(state: PanelState, sent: ChoiceRun, stepped: ChoiceRun, draw: () => void): void {
  const current = state.reviewQuiz;
  if (current?.run !== sent) return;
  state.reviewQuiz = { ...current, run: stepped };
  draw();
}

/** Picks a choice on the question on screen and sends its answer; the reply counts it only while the pick is still the run's. */
export function chooseQuizAnswer(
  state: PanelState,
  send: <T>(message: PanelMessage) => Promise<T>,
  draw: () => void,
  choice: number,
): void {
  const current = state.reviewQuiz;
  const run = current?.run;
  if (current?.status !== "ready" || run === undefined) return;
  const question = currentQuestion(run);
  if (question === undefined) return;
  const sent = choose(run, choice);
  if (sent === run) return;
  state.reviewQuiz = { ...current, run: sent };
  draw();
  void send<MiniQuizAnswerOut>({ type: "panel:miniQuizAnswer", questionId: question.id, choice }).then(
    (answer) => settleRun(state, sent, answered(sent, answer), draw),
    () => settleRun(state, sent, answerFailed(sent, QUIZ_RUN_TEXT.answerFailed), draw),
  );
}

/** Goes on from an answered question to the next one, or to the result screen. */
export function nextQuizQuestion(state: PanelState, draw: () => void): void {
  const current = state.reviewQuiz;
  const run = current?.run;
  if (current?.status !== "ready" || run === undefined) return;
  const stepped = next(run);
  if (stepped === run) return;
  state.reviewQuiz = { ...current, run: stepped };
  draw();
}

/** Marks a concept known once: the send is made only from an idle or refused mark. */
export function markQuizConceptKnown(
  state: PanelState,
  send: <T>(message: PanelMessage) => Promise<T>,
  draw: () => void,
  conceptId: number,
): void {
  const current = state.reviewQuiz;
  const run = current?.run;
  if (current?.status !== "ready" || run === undefined) return;
  const starting = startMark(run, conceptId);
  if (starting === run) return;
  state.reviewQuiz = { ...current, run: starting };
  draw();
  void send<void>({ type: "panel:setConcept", conceptId, state: "known" }).then(
    () => settleRun(state, starting, markedKnown(starting, conceptId), draw),
    () => settleRun(state, starting, markRefused(starting, conceptId), draw),
  );
}
