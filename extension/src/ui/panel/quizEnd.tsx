import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import type { ReviewState } from "../../messages";
import { mountPreact } from "../jsx/mount";
import { runInCallback } from "../jsx/keptHosts";
import "../jsx/webAwesomeTags";
import { renderStateMenu } from "../stateMenu";
import { TEXT_QUIZ_END } from "../strings";

const [, TITLE, NOTE, , SUMMARY, ADD_TO_LIST, DONE, NOT_SYNCED] = TEXT_QUIZ_END;

/** One concept of the quiz result: its id, label and whether the core has the mark. */
interface QuizEndConcept {
  id: number;
  label: string;
  synced: boolean;
}

/** Props of the quiz-end screen: the concepts the quiz touched, in order. */
interface QuizEndProps {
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
  // The last state the core saved for this row; the pressed icon shows it.
  const [pressed, setPressed] = useState<ReviewState | null>(null);
  const mark = (state: ReviewState): void => {
    actions.onSet(concept.id, state).then(
      () => {
        setUnsynced(false);
        setPressed(state);
      },
      () => setUnsynced(true),
    );
  };
  // The state icons (New, Learning, Known) are built in the ref (not during render), and rebuilt only when the
  // pressed state changes; the latest mark handler is read on each press.
  const latestMark = useRef(mark);
  latestMark.current = mark;
  const menu = useRef<HTMLElement | null>(null);
  const menuState = useRef<ReviewState | null | undefined>(undefined);
  const attachMenu = (slot: HTMLElement | null): void => {
    if (slot === null) return;
    if (menu.current === null || menuState.current !== pressed) {
      menu.current = runInCallback(() => renderStateMenu(pressed, (state) => latestMark.current(state), "wa-button"));
      menuState.current = pressed;
    }
    slot.replaceChildren(menu.current);
  };
  return (
    <li class="concept">
      <span class="label">{concept.label}</span>
      <span class="states" ref={attachMenu} />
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
