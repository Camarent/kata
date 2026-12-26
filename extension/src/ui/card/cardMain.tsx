/**
 * Floating card, main screen: header with the mascot, the connection dot and the cross; the page's
 * concept counts as tiles; the top gaps (new concepts, as text); and the card's actions.
 * Scan and Quiz are off while the server is down. Text comes from TEXT_CARD_MAIN.
 */
import { EXAM_MODE_TEXT, TEXT_CARD_MAIN, TEXT_CARD_TITLE } from "../strings";
import type { JSX } from "preact";
import { Btn } from "../jsx/Btn";
import { MascotIcon } from "./mascot";
import { CardHead } from "./cardHead";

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

/** The assistant menu entry. Not in the screen inventory yet, so it is kept here, not in TEXT_CARD_MAIN. */
const ASK = "Ask kata";
/** The daily line's copy; the item count follows it. Not in the screen inventory yet, so kept here. */
const DAILY_LINE = "Today's five minutes";

/** Most top gaps the card lists. */
export const TOP_GAPS_MAX = 3;

/** Concept counts of the scanned page. */
export interface PageCounts {
  new: number;
  learning: number;
  known: number;
}

/** What the main card shows: counts are null before any scan; `topGaps` are the new concepts' labels in page order. */
export interface CardMainState {
  counts: PageCounts | null;
  /** The page has a stored scan, though this card did not scan it: the no-scan line is then left out. */
  storedScan?: boolean | undefined;
  topGaps: string[];
  serverDown: boolean;
  focusOn: boolean;
  /** Exam mode is on: the exam mode button then asks to end it. */
  examOn: boolean;
  /** Items in today's daily session. Absent until loaded or with no daily client: then no daily line is drawn. */
  dailyCount?: number | undefined;
}

/** Callbacks of the main card, one per button. */
export interface CardMainActions {
  onScan(): void;
  onSummary(): void;
  onQuiz(): void;
  onFocus(): void;
  /** Opens the assistant screen. */
  onAssistant(): void;
  /** Opens today's five minutes (the daily session). */
  onDaily?(): void;
  /** Starts or ends exam mode, as the pin menu's exam mode item does. */
  onExamToggle(): void;
  onOpenPanel(): void;
  onCollapse(): void;
}

/** The main card as a Preact component. */
export function CardMain({
  state,
  actions,
}: {
  state: CardMainState;
  actions: CardMainActions;
}): JSX.Element {
  const {
    counts,
    storedScan,
    topGaps,
    serverDown,
    focusOn,
    examOn,
    dailyCount,
  } = state;
  return (
    <div class="card card-main">
      <CardHead
        title={
          <>
            <MascotIcon />
            <span class="card-title">{TEXT_CARD_TITLE}</span>
            <span
              class={serverDown ? "dot down" : "dot up"}
              aria-hidden="true"
            />
          </>
        }
        onClose={() => actions.onCollapse()}
      />
      <h3>{TOP_GAPS}</h3>
      {counts === null ? (
        !storedScan && <p class="no-scan">{NO_SCAN}</p>
      ) : (
        <ul class="counts">
          <li class="count" data-state="new">
            <b>{counts.new}</b>
            <span>{NEW}</span>
          </li>
          <li class="count" data-state="learning">
            <b>{counts.learning}</b>
            <span>{LEARNING}</span>
          </li>
          <li class="count" data-state="known">
            <b>{counts.known}</b>
            <span>{KNOWN}</span>
          </li>
        </ul>
      )}
      {topGaps.length > 0 && (
        <ul class="top-gaps">
          {topGaps.slice(0, TOP_GAPS_MAX).map((label) => (
            <li key={label}>{label}</li>
          ))}
        </ul>
      )}
      {dailyCount !== undefined && (
        <button
          type="button"
          class="daily-line"
          onClick={() => actions.onDaily?.()}
        >
          {`${DAILY_LINE}: ${dailyCount}`}
        </button>
      )}
      {serverDown && <p class="server-down">{SERVER_DOWN}</p>}
      <p class="panel-note">{PANEL_NOTE}</p>
      <div class="btn-row">
        <Btn
          label={SCAN}
          onClick={actions.onScan}
          cls="scan primary"
          disabled={serverDown}
        />
        <Btn label={SUMMARY} onClick={actions.onSummary} cls="summary" />
        <Btn
          label={QUIZ}
          onClick={actions.onQuiz}
          cls="quiz"
          disabled={serverDown}
        />
        <Btn
          label={FOCUS}
          onClick={actions.onFocus}
          cls={focusOn ? "focus on" : "focus"}
        />
        <Btn
          label={EXAM_MODE_TEXT.pinMenu}
          onClick={actions.onExamToggle}
          cls={examOn ? "exam-mode on" : "exam-mode"}
        />
        <Btn label={ASK} onClick={actions.onAssistant} cls="assistant" />
        <Btn
          label={OPEN_PANEL}
          onClick={actions.onOpenPanel}
          cls="open-panel"
        />
        <Btn label={COLLAPSE} onClick={actions.onCollapse} cls="x" />
      </div>
    </div>
  );
}
