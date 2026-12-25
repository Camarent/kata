/**
 * The choice-quiz controller shared by the card and the side panel: sends a pick, Mark as Known and the
 * steps between questions, and applies each reply to the run the surface holds. The surface supplies the
 * run store (read it, write it and redraw) and the two sends; the controller owns the stale-reply guard
 * and the failure copy.
 */
import type { MiniQuizAnswerOut } from "../coreClientTracks";
import {
  answered,
  answerFailed,
  choose,
  currentQuestion,
  markedKnown,
  markRefused,
  next,
  startMark,
  type ChoiceRun,
} from "./choiceQuizRun";
import { studyMessage } from "./userMessage";

/** The run a surface holds: `read` gives the run on screen (undefined when no run is open); `write` stores it and redraws. */
export interface ChoiceQuizStore {
  read(): ChoiceRun | undefined;
  write(run: ChoiceRun): void;
}

/** The two calls a quiz run makes: one answer for a pick, one Mark as Known for a concept. */
export interface ChoiceQuizSend {
  answer(questionId: number, choice: number): Promise<MiniQuizAnswerOut>;
  markKnown(conceptId: number): Promise<void>;
}

/**
 * Applies a reply's step to the run on screen, only while that run is still the one that was sent: the
 * questions array is the run's identity, so a Stop or a new run drops the reply, while another mark on the
 * same run does not.
 */
function settle(store: ChoiceQuizStore, sent: ChoiceRun, step: (run: ChoiceRun) => ChoiceRun): void {
  const current = store.read();
  if (current === undefined || current.questions !== sent.questions) return;
  store.write(step(current));
}

/** Picks a choice on the question on screen and sends its answer; a failed send shows its study copy and lets the pick be made again. */
export function chooseAnswer(store: ChoiceQuizStore, send: ChoiceQuizSend, choice: number): void {
  const run = store.read();
  if (run === undefined) return;
  const question = currentQuestion(run);
  if (question === undefined) return;
  const sent = choose(run, choice);
  if (sent === run) return;
  store.write(sent);
  send.answer(question.id, choice).then(
    (answer) => {
      settle(store, sent, (current) => answered(current, answer));
    },
    (err: unknown) => {
      settle(store, sent, (current) => answerFailed(current, studyMessage(err)));
    },
  );
}

/** Goes on from an answered question to the next one, or to the result screen. */
export function nextQuestion(store: ChoiceQuizStore): void {
  const run = store.read();
  if (run === undefined) return;
  const stepped = next(run);
  if (stepped === run) return;
  store.write(stepped);
}

/** Marks a concept known once: the send is made only from an idle or refused mark; each reply settles its own mark. */
export function markKnown(store: ChoiceQuizStore, send: ChoiceQuizSend, conceptId: number): void {
  const run = store.read();
  if (run === undefined) return;
  const starting = startMark(run, conceptId);
  if (starting === run) return;
  store.write(starting);
  send.markKnown(conceptId).then(
    () => {
      settle(store, starting, (current) => markedKnown(current, conceptId));
    },
    () => {
      settle(store, starting, (current) => markRefused(current, conceptId));
    },
  );
}
