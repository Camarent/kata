import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { ReviewState } from "../../messages";
import { mountPreact } from "../jsx/mount";
import "../jsx/webAwesomeTags";
import { TEXT_QUIZ_END } from "../strings";

const [MARK_NEW, TITLE, NOTE, MARK_KNOWN, SUMMARY, ADD_TO_LIST, DONE, NOT_SYNCED] = TEXT_QUIZ_END;

/** The two mark buttons of a concept row, in button order. */
const MARKS = [
  [MARK_NEW, "new"],
  [MARK_KNOWN, "known"],
] as const;

/** One concept of the quiz result: its id, label and whether the core has the mark. */
export interface QuizEndConcept {
  id: number;
  label: string;
  synced: boolean;
}

/** Props of the quiz-end screen: the concepts the quiz touched, in order. */
export interface QuizEndProps {
  concepts: QuizEndConcept[];
}

/** User actions of the quiz end: a concept state change, and Done. */
export interface QuizEndActions {
  onSet(conceptId: number, state: ReviewState): Promise<void>;
  /** Add to list: opens the list picker for the concept. */
  onAddToList(conceptId: number): void;
  /** The summary button of the mini quiz result. */
  onSummary(): void;
  onDone(): void;
}

/** One concept row. A failed mark shows the Not synced badge; a mark that saves clears it. */
function QuizEndRow({ concept, actions }: { concept: QuizEndConcept; actions: QuizEndActions }): JSX.Element {
  const [unsynced, setUnsynced] = useState(!concept.synced);
  const mark = (state: ReviewState): void => {
    actions.onSet(concept.id, state).then(
      () => setUnsynced(false),
      () => setUnsynced(true),
    );
  };
  return (
    <li class="concept">
      <span class="label">{concept.label}</span>
      {MARKS.map(([text, state]) => (
        <wa-button key={state} class="btn mark" type="button" onClick={() => mark(state)}>
          {text}
        </wa-button>
      ))}
      <wa-button class="btn add-to-list" type="button" onClick={() => actions.onAddToList(concept.id)}>
        {ADD_TO_LIST}
      </wa-button>
      {unsynced && <span class="badge">{NOT_SYNCED}</span>}
    </li>
  );
}

/** Quiz end screen: the title, the note, one row per concept, the summary button and Done. */
function QuizEndScreen({ props, actions }: { props: QuizEndProps; actions: QuizEndActions }): JSX.Element {
  return (
    <section class="quiz-end">
      <h2>{TITLE}</h2>
      <p class="note">{NOTE}</p>
      <ul class="concepts">
        {props.concepts.map((concept) => (
          <QuizEndRow key={concept.id} concept={concept} actions={actions} />
        ))}
      </ul>
      <wa-button class="btn summary" type="button" onClick={() => actions.onSummary()}>
        {SUMMARY}
      </wa-button>
      <wa-button class="btn done" type="button" onClick={() => actions.onDone()}>
        {DONE}
      </wa-button>
    </section>
  );
}

/**
 * Quiz result: the title, the note that right answers move New concepts to Learning, one row per
 * concept with Mark as New and Mark as Known, a Not synced badge for unsynced marks, and Done.
 */
export function renderQuizEnd(props: QuizEndProps, actions: QuizEndActions): HTMLElement {
  return mountPreact(QuizEndScreen, { props, actions });
}
