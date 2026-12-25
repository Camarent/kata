/**
 * The on-page quiz run as plain data: the questions, the question on screen, the answer in flight,
 * the count of right answers and the Mark as Known state of each concept the answers returned. The
 * steps are pure; the card keeps the run outside its component, so a redraw keeps the progress.
 */
import type { MiniQuizAnswerOut } from "../coreClientTracks";
import type { MiniQuestion } from "../coreClientTypes";

/** A concept an answer named: offered as Mark as Known on the result screen. */
export interface RunConcept {
  readonly id: number;
  readonly label: string;
}

/** Where one Mark as Known press stands. `refused` means the last send was refused; it can be pressed again. */
export type MarkState =
  | { readonly kind: "idle" }
  | { readonly kind: "sending" }
  | { readonly kind: "marked" }
  | { readonly kind: "refused" };

/** The phase of the question on screen. */
export type RunPhase =
  | { readonly kind: "choosing" }
  | { readonly kind: "sending"; readonly choice: number }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "answered"; readonly choice: number; readonly answer: MiniQuizAnswerOut };

/** The whole run. `position` past the last question means the run is finished. */
export interface ChoiceRun {
  readonly questions: readonly MiniQuestion[];
  readonly position: number;
  readonly phase: RunPhase;
  readonly right: number;
  readonly concepts: readonly RunConcept[];
  readonly marks: Readonly<Record<number, MarkState>>;
}

/** A run at its first question, nothing answered. */
export function startRun(questions: readonly MiniQuestion[]): ChoiceRun {
  return { questions, position: 0, phase: { kind: "choosing" }, right: 0, concepts: [], marks: {} };
}

/** The question on screen; undefined once the run is finished. */
export function currentQuestion(run: ChoiceRun): MiniQuestion | undefined {
  return run.questions[run.position];
}

/** True when every question was answered and the result screen shows. */
export function isFinished(run: ChoiceRun): boolean {
  return run.position >= run.questions.length;
}

/** Mark state of one concept; a concept never pressed is idle. */
export function markOf(run: ChoiceRun, conceptId: number): MarkState {
  return run.marks[conceptId] ?? { kind: "idle" };
}

/** Step: a choice is picked and its answer is sent. Only a question that waits for a pick takes it. */
export function choose(run: ChoiceRun, choice: number): ChoiceRun {
  if (run.phase.kind !== "choosing" && run.phase.kind !== "failed") return run;
  return { ...run, phase: { kind: "sending", choice } };
}

/** Step: the answer came back. Counts a right answer and keeps the concept the answer named. */
export function answered(run: ChoiceRun, answer: MiniQuizAnswerOut): ChoiceRun {
  if (run.phase.kind !== "sending") return run;
  const concept = answer.concept;
  const concepts =
    concept == null || run.concepts.some((known) => known.id === concept.id)
      ? run.concepts
      : [...run.concepts, { id: concept.id, label: concept.label }];
  return {
    ...run,
    phase: { kind: "answered", choice: run.phase.choice, answer },
    right: answer.correct ? run.right + 1 : run.right,
    concepts,
  };
}

/** Step: the answer send failed. The question waits again, so the choice can be made again. */
export function answerFailed(run: ChoiceRun, message: string): ChoiceRun {
  if (run.phase.kind !== "sending") return run;
  return { ...run, phase: { kind: "failed", message } };
}

/** Step: go on from an answered question to the next one, or to the result screen. */
export function next(run: ChoiceRun): ChoiceRun {
  if (run.phase.kind !== "answered") return run;
  return { ...run, position: run.position + 1, phase: { kind: "choosing" } };
}

/** Step: a Mark as Known press starts its send. Only an idle or refused concept takes it, so the send goes once. */
export function startMark(run: ChoiceRun, conceptId: number): ChoiceRun {
  const state = markOf(run, conceptId).kind;
  if (state !== "idle" && state !== "refused") return run;
  return setMark(run, conceptId, { kind: "sending" });
}

/** Step: the concept is marked known. */
export function markedKnown(run: ChoiceRun, conceptId: number): ChoiceRun {
  return setMark(run, conceptId, { kind: "marked" });
}

/** Step: the Mark as Known send was refused. The button can be pressed again. */
export function markRefused(run: ChoiceRun, conceptId: number): ChoiceRun {
  return setMark(run, conceptId, { kind: "refused" });
}

function setMark(run: ChoiceRun, conceptId: number, state: MarkState): ChoiceRun {
  return { ...run, marks: { ...run.marks, [conceptId]: state } };
}
