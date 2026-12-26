import type { ComponentChild } from "preact";
import { CARD_QUIZ_MAX_QUESTIONS, CardQuiz, type QuizStatus } from "./ui/card/cardQuiz";
import { startRun, type ChoiceRun } from "./ui/choiceQuizRun";
import {
  chooseAnswer,
  markKnown,
  nextQuestion,
  type ChoiceQuizSend,
  type ChoiceQuizStore,
} from "./ui/choiceQuizController";
import {
  requestMarkKnown,
  requestMiniQuiz,
  requestMiniQuizAnswer,
  type RequestRuntime,
} from "./cardRequests";
import { MINI_QUIZ_TIMEOUT_MS } from "./ui/quizStrings";

/** What the quiz screen needs from the card host: the runtime, the page, and the screen actions. */
export interface QuizDeps {
  runtime: RequestRuntime;
  doc: Document;
  draw(card: ComponentChild, scan?: boolean): void;
  showMain(): void;
  /** Closes the card (the main card's cross path). */
  collapse(): void;
  isCurrent(card: ComponentChild): boolean;
}

/** The quiz screen of the card host. */
export interface QuizScreen {
  /** The card's Quiz button and Retry: draws the quiz card, then fills it when the mini quiz reply arrives. */
  showQuiz(): void;
}

/**
 * Owns the card's mini quiz run: the run the card holds, its quiz card screen, and the answer and Mark as
 * Known requests over the runtime.
 */
export function createQuiz(deps: QuizDeps): QuizScreen {
  /** The quiz run the card shows. Kept here, not in the component, so a redraw keeps the progress. */
  let quizRun: ChoiceRun | null = null;
  const quizActions = {
    onStop: () => {
      // Dropping the run makes replies still in flight miss their guard.
      quizRun = null;
      deps.showMain();
    },
    onRetry: () => showQuiz(),
    onCollapse: () => {
      // The cross drops the run like Stop does, then closes the card as the main card's cross does.
      quizRun = null;
      deps.collapse();
    },
    onChoose: (choice: number) => chooseQuizAnswer(choice),
    onNext: () => nextQuizQuestion(),
    onMarkKnown: (conceptId: number) => markQuizConceptKnown(conceptId),
  };
  /** Draws the quiz run as it stands now. */
  function drawQuizRun(): void {
    if (quizRun !== null) deps.draw(<CardQuiz status={{ kind: "ready", run: quizRun }} actions={quizActions} />);
  }
  /** The card's run store: the run the card holds, redrawn on each write; null means no run is open. */
  const quizStore: ChoiceQuizStore = {
    read: () => quizRun ?? undefined,
    write: (run) => {
      quizRun = run;
      drawQuizRun();
    },
  };
  /** The card's sends for the quiz run: one answer request and one Mark as Known request over the runtime. */
  const quizSends: ChoiceQuizSend = {
    answer: (questionId, choice) => requestMiniQuizAnswer(deps.runtime, questionId, choice),
    markKnown: (conceptId) => requestMarkKnown(deps.runtime, conceptId),
  };
  /** Picks a choice: draws the pick, sends the answer, and counts it when the reply comes back. */
  function chooseQuizAnswer(choice: number): void {
    chooseAnswer(quizStore, quizSends, choice);
  }
  function nextQuizQuestion(): void {
    nextQuestion(quizStore);
  }
  /** Marks a concept known once: the send is made only from an idle or refused mark. */
  function markQuizConceptKnown(conceptId: number): void {
    markKnown(quizStore, quizSends, conceptId);
  }
  /**
   * The card's Quiz button and Retry: draws the quiz card, then fills it when the mini quiz reply arrives.
   * A refused reply or one that misses MINI_QUIZ_TIMEOUT_MS shows the error line with Retry.
   */
  function showQuiz(): void {
    quizRun = null;
    const loading = (
      <CardQuiz status={{ kind: "loading" }} actions={quizActions} />
    );
    deps.draw(loading);
    // The user stopped the quiz or moved to another card while waiting: drop the status.
    const settle = (status: QuizStatus): void => {
      clearTimeout(timer);
      if (!deps.isCurrent(loading)) return;
      if (status.kind === "ready") quizRun = status.run;
      deps.draw(<CardQuiz status={status} actions={quizActions} />);
    };
    const timer = setTimeout(
      () => settle({ kind: "error" }),
      MINI_QUIZ_TIMEOUT_MS,
    );
    void requestMiniQuiz(deps.runtime, deps.doc.location.href).then((questions) => {
      if (questions === null) settle({ kind: "error" });
      else if (questions.length === 0) settle({ kind: "empty" });
      else
        settle({
          kind: "ready",
          run: startRun(questions.slice(0, CARD_QUIZ_MAX_QUESTIONS)),
        });
    });
  }
  return { showQuiz };
}
