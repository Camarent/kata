/**
 * Floating card, main screen: the page's concept counts and the card's actions.
 * Scan and Quiz are off while the server is down. Text comes from TEXT_CARD_MAIN.
 */
import { EXAM_MODE_TEXT, TEXT_CARD_MAIN } from "../strings";
import type { JSX } from "preact";
import { Btn } from "../jsx/Btn";

const [
  NEW,
  LEARNING,
  KNOWN,
  TOP_GAPS,
  NO_SCAN,
  SCAN,
  SUMMARY,
  QUIZ,
  FOCUS,
  OPEN_PANEL,
  COLLAPSE,
  SERVER_DOWN,
  PANEL_NOTE,
] = TEXT_CARD_MAIN;

/** Concept counts of the scanned page. */
export interface PageCounts {
  new: number;
  learning: number;
  known: number;
}

/** What the main card shows: counts are null before any scan. */
export interface CardMainState {
  counts: PageCounts | null;
  serverDown: boolean;
  focusOn: boolean;
  /** Exam mode is on: the exam mode button then asks to end it. */
  examOn: boolean;
}

/** Callbacks of the main card, one per button. */
export interface CardMainActions {
  onScan(): void;
  onSummary(): void;
  onQuiz(): void;
  onFocus(): void;
  /** Starts or ends exam mode, as the pin menu's exam mode item does. */
  onExamToggle(): void;
  onOpenPanel(): void;
  onCollapse(): void;
}

/** The main card as a Preact component. */
export function CardMain({ state, actions }: { state: CardMainState; actions: CardMainActions }): JSX.Element {
  const { counts, serverDown, focusOn, examOn } = state;
  return (
    <div class="card card-main">
      <h3>{TOP_GAPS}</h3>
      {counts === null ? (
        <p class="no-scan">{NO_SCAN}</p>
      ) : (
        <ul class="counts">
          <li>{`${NEW}: ${counts.new}`}</li>
          <li>{`${LEARNING}: ${counts.learning}`}</li>
          <li>{`${KNOWN}: ${counts.known}`}</li>
        </ul>
      )}
      {serverDown && <p class="server-down">{SERVER_DOWN}</p>}
      <Btn label={SCAN} onClick={actions.onScan} cls="scan" disabled={serverDown} />
      <Btn label={SUMMARY} onClick={actions.onSummary} cls="summary" />
      <Btn label={QUIZ} onClick={actions.onQuiz} cls="quiz" disabled={serverDown} />
      <Btn label={FOCUS} onClick={actions.onFocus} cls={focusOn ? "focus on" : "focus"} />
      <Btn label={EXAM_MODE_TEXT.pinMenu} onClick={actions.onExamToggle} cls={examOn ? "exam-mode on" : "exam-mode"} />
      <Btn label={OPEN_PANEL} onClick={actions.onOpenPanel} cls="open-panel" />
      <Btn label={COLLAPSE} onClick={actions.onCollapse} cls="x" />
      <p class="panel-note">{PANEL_NOTE}</p>
    </div>
  );
}
