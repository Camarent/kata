import type { JSX } from "preact";
import type { PanelTab } from "../../types";
import type { PanelState } from "../../sidepanelState";
import type { OpenQuestion } from "../../coreClientLearningRecord";
import { nextStepCopy, PACE_COPY, SCAN_RESULTS_TEXT, TODAY_COPY } from "../strings";
import type { PaceMessage } from "../../weeklyPace";
import { stateOf } from "./graphRows";
import { LowerQuestionCard } from "./lowerQuestion";

/** The weekly pace card's line for one correction. */
export function paceText(pace: PaceMessage): string {
  switch (pace.kind) {
    case "behind":
      return PACE_COPY.behind(pace.goal, pace.conceptsPerWeek);
    case "move_date":
      return PACE_COPY.moveDate(pace.goal);
    case "on_track":
      return PACE_COPY.onTrack(pace.goal);
  }
}

/** The one suggestion the Today tab shows; `action` is the button that opens the tab it names. */
export interface TodaySuggestion {
  readonly text: string;
  readonly action?: { readonly label: string; readonly tab: PanelTab };
  /** The daily suggestion: its button starts the daily session in the tab. */
  readonly daily?: true;
}

/** Label of the button that starts the daily session. */
const START_DAILY_LABEL = "Start";

/**
 * The suggestion for state, from the first rule that applies: daily items due, new concepts on the open page,
 * the next step of the daily read, tracks loaded and empty, else rest. Exam mode on, its read failed, or
 * state.today unset (the daily read has not landed) shows no suggestion at all.
 */
export function todaySuggestion(state: PanelState): TodaySuggestion | null {
  if (state.examMode === true || state.examReadFailed === true || state.today === undefined) return null;
  const due = state.today.dailyDue ?? 0;
  if (due > 0) return { text: TODAY_COPY.daily(due), daily: true };
  const newCount = (state.graph?.concepts ?? []).filter(
    (concept) => stateOf(state.conceptStates, concept.id) === "new",
  ).length;
  if (newCount > 0) {
    return { text: TODAY_COPY.newConcepts(newCount), action: { label: SCAN_RESULTS_TEXT.scan, tab: "scan" } };
  }
  const step = state.today.nextStep;
  if (step !== undefined) {
    const action =
      step.kind === "read"
        ? { label: SCAN_RESULTS_TEXT.scan, tab: "scan" as const }
        : { label: SCAN_RESULTS_TEXT.tracks, tab: "tracks" as const };
    return { text: nextStepCopy(step), action };
  }
  const tracks = state.tracks;
  if (tracks !== undefined && (tracks.state === "empty" || (tracks.state === "ready" && tracks.rows.length === 0))) {
    return { text: TODAY_COPY.noGoals, action: { label: SCAN_RESULTS_TEXT.tracks, tab: "tracks" } };
  }
  return { text: TODAY_COPY.rest };
}

interface TodayTabProps {
  /** The suggestion to show; null shows none (exam mode). */
  readonly suggestion: TodaySuggestion | null;
  /** Text of a failed daily read, shown above the suggestion. */
  readonly error?: string;
  /** Open lower questions; the lowering card shows above the suggestion. */
  readonly lowerQuestions?: readonly OpenQuestion[];
  /** The message of the last refused lower-question answer. */
  readonly lowerQuestionError?: string;
  /** Answers the shown lower question. */
  readonly onAnswerLowerQuestion?: (questionId: number, lower: boolean) => Promise<void>;
  /** Opens a tab from the suggestion's button. */
  readonly onOpen: (tab: PanelTab) => void | Promise<void>;
  /** Starts the daily session from the daily suggestion's button. */
  readonly onStartDaily?: () => void | Promise<void>;
  /** The weekly pace correction to show; null or unset shows no card (exam mode, dismissed, or no dated goal). */
  readonly pace?: PaceMessage | null;
  /** Got it on the pace card. */
  readonly onPaceGotIt?: () => void | Promise<void>;
}

/** Today tab: the error line of a failed daily read, the lowering card, the one suggestion with its button, then the weekly pace card. */
export function TodayTab({
  suggestion,
  error,
  lowerQuestions,
  lowerQuestionError,
  onAnswerLowerQuestion,
  onOpen,
  onStartDaily,
  pace,
  onPaceGotIt,
}: TodayTabProps): JSX.Element {
  const action = suggestion?.action;
  return (
    <section class="today">
      {error === undefined ? null : <p class="status">{error}</p>}
      <LowerQuestionCard questions={lowerQuestions ?? []} error={lowerQuestionError} onAnswer={onAnswerLowerQuestion} />
      {suggestion === null ? null : (
        <div class="today-suggestion">
          <p>{suggestion.text}</p>
          {action === undefined ? null : (
            <button type="button" class="today-action" onClick={() => void onOpen(action.tab)}>
              {action.label}
            </button>
          )}
          {suggestion.daily !== true ? null : (
            <button type="button" class="today-action" onClick={() => void onStartDaily?.()}>
              {START_DAILY_LABEL}
            </button>
          )}
        </div>
      )}
      {pace === undefined || pace === null ? null : (
        <div class="today-pace">
          <p>{paceText(pace)}</p>
          <button type="button" class="today-action" onClick={() => void onPaceGotIt?.()}>
            {PACE_COPY.gotIt}
          </button>
          <button type="button" class="today-action" onClick={() => void onOpen("tracks")}>
            {PACE_COPY.changeDate}
          </button>
        </div>
      )}
    </section>
  );
}
