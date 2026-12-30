import type { JSX } from "preact";
import type { PanelTab } from "../../types";
import type { PanelState } from "../../sidepanelState";
import { SCAN_RESULTS_TEXT, TODAY_COPY } from "../strings";
import { stateOf } from "./graphView";

/** The one suggestion the Today tab shows; `action` is the button that opens the tab it names. */
export interface TodaySuggestion {
  readonly text: string;
  readonly action?: { readonly label: string; readonly tab: PanelTab };
}

/**
 * The suggestion for state, from the first rule that applies: daily items due, new concepts on the open page,
 * tracks loaded and empty, else rest. Exam mode on, its read failed, or state.today unset (the daily read has
 * not landed) shows no suggestion at all.
 */
export function todaySuggestion(state: PanelState): TodaySuggestion | null {
  if (state.examMode === true || state.examReadFailed === true || state.today === undefined) return null;
  const due = state.today.dailyDue ?? 0;
  if (due > 0) return { text: TODAY_COPY.daily(due) };
  const newCount = (state.graph?.concepts ?? []).filter(
    (concept) => stateOf(state.conceptStates, concept.id) === "new",
  ).length;
  if (newCount > 0) {
    return { text: TODAY_COPY.newConcepts(newCount), action: { label: SCAN_RESULTS_TEXT.scan, tab: "scan" } };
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
  /** Opens a tab from the suggestion's button. */
  readonly onOpen: (tab: PanelTab) => void | Promise<void>;
}

/** Today tab: the error line of a failed daily read, then the one suggestion with its button. */
export function TodayTab({ suggestion, error, onOpen }: TodayTabProps): JSX.Element {
  const action = suggestion?.action;
  return (
    <section class="today">
      {error === undefined ? null : <p class="status">{error}</p>}
      {suggestion === null ? null : (
        <div class="today-suggestion">
          <p>{suggestion.text}</p>
          {action === undefined ? null : (
            <button type="button" class="today-action" onClick={() => void onOpen(action.tab)}>
              {action.label}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
