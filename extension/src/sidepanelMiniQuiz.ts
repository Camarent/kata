import type { MiniQuizAnswerOut, MiniQuizScope } from "./coreClientTracks";
import type { MiniQuestion } from "./coreClientTypes";
import type { PanelMessage, ReviewState } from "./messages";
import type { ReviewQuizRun, PanelState } from "./sidepanelState";
import { MINI_QUIZ_TIMEOUT_MS } from "./ui/quizStrings";
import { startRun } from "./ui/choiceQuizRun";
import {
  chooseAnswer,
  markKnown,
  nextQuestion,
  type ChoiceQuizSend,
  type ChoiceQuizStore,
} from "./ui/choiceQuizController";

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

/** The run store of the panel: the run on screen while the quiz is ready, redrawn on each write. */
function panelStore(state: PanelState, draw: () => void): ChoiceQuizStore {
  return {
    read: () => {
      const current = state.reviewQuiz;
      return current?.status === "ready" ? current.run : undefined;
    },
    write: (run) => {
      const current = state.reviewQuiz;
      if (current?.status !== "ready") return;
      state.reviewQuiz = { ...current, run };
      draw();
    },
  };
}

/** Records one accepted concept mark in the panel states, so This page and Today count it without a reload. */
export function recordConceptState(state: PanelState, conceptId: number, mark: ReviewState): void {
  state.conceptStates = new Map<number, string>([...(state.conceptStates ?? []), [conceptId, mark]]);
}

/** The panel's sends for the quiz run: one answer request and one Mark as Known request. */
function panelSends(state: PanelState, send: <T>(message: PanelMessage) => Promise<T>): ChoiceQuizSend {
  return {
    answer: (questionId, choice) =>
      send<MiniQuizAnswerOut>({ type: "panel:miniQuizAnswer", questionId, choice }),
    markKnown: async (conceptId) => {
      await send<void>({ type: "panel:setConcept", conceptId, state: "known" });
      recordConceptState(state, conceptId, "known");
    },
  };
}

/** Picks a choice on the question on screen and sends its answer; the reply counts it only while the run is still open. */
export function chooseQuizAnswer(
  state: PanelState,
  send: <T>(message: PanelMessage) => Promise<T>,
  draw: () => void,
  choice: number,
): void {
  chooseAnswer(panelStore(state, draw), panelSends(state, send), choice);
}

/** Goes on from an answered question to the next one, or to the result screen. */
export function nextQuizQuestion(state: PanelState, draw: () => void): void {
  nextQuestion(panelStore(state, draw));
}

/** Marks a concept known once: the send is made only from an idle or refused mark. */
export function markQuizConceptKnown(
  state: PanelState,
  send: <T>(message: PanelMessage) => Promise<T>,
  draw: () => void,
  conceptId: number,
): void {
  markKnown(panelStore(state, draw), panelSends(state, send), conceptId);
}
