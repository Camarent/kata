import type { PanelMessage } from "./messages";
import type { PanelState } from "./sidepanelState";
import type { Goal, GoalSource, TrackPage } from "./coreClientTypes";
import { trackDetailView, trackRowView } from "./trackViews";
import { sortTrackRows } from "./sidepanelTrackSort";
import type { DatedGoal } from "./weeklyPace";

const DAYS_PER_WEEK = 7;

/** A goal as the weekly pace check reads it; a goal without a date is not checked, so it gives no entry. */
export function paceGoalOf(goal: Goal): DatedGoal[] {
  if (goal.deadline === null) return [];
  return [
    {
      name: goal.name,
      known: goal.known,
      total: goal.total,
      velocityPerWeek: goal.velocity_per_day * DAYS_PER_WEEK,
      deadline: goal.deadline,
    },
  ];
}

/** Length of the date part of an ISO timestamp (`YYYY-MM-DD`). */
const ISO_DATE_LENGTH = 10;

/**
 * The first goal of each track, read in one panel:trackGoals request. A track absent from the reply or with an
 * empty goal list has no entry; a refused request leaves every track without one.
 */
async function firstGoals(
  send: <T>(message: PanelMessage) => Promise<T>,
  trackIds: number[],
): Promise<Record<number, Goal>> {
  if (trackIds.length === 0) return {};
  try {
    const byTrack = await send<Record<number, Goal[]>>({
      type: "panel:trackGoals",
      trackIds,
    });
    const firsts: Record<number, Goal> = {};
    for (const trackId of trackIds) {
      const first = byTrack[trackId]?.[0];
      if (first !== undefined) firsts[trackId] = first;
    }
    return firsts;
  } catch {
    return {};
  }
}

/**
 * Loads the Tracks tab from the panel:tracks reply, then the first goal of every track in one panel:trackGoals
 * request; a refused goals call leaves every track without a goal. A refused list shows the could-not-load state.
 * Bound: goals are read only for the tracks of the one page panel:tracks returns, never for the whole track history.
 * Cost: two core GETs per reload (the track list and one batch goals read), whatever the page size.
 * The caller passes the panel state, its message sender and its redraw.
 */
export async function loadTrackList(
  state: PanelState,
  send: <T>(message: PanelMessage) => Promise<T>,
  draw: () => void,
): Promise<void> {
  const sort = state.tracks?.sort ?? "name";
  const order = state.tracks?.order ?? "direct";
  state.tracks = { state: "loading", rows: [], sort, order };
  draw();
  try {
    const page = await send<TrackPage>({ type: "panel:tracks" });
    const goalByTrack = await firstGoals(
      send,
      page.items.map((track) => track.id),
    );
    const withGoal = page.items.map((track) => ({
      track,
      goal: goalByTrack[track.id],
    }));
    const rows = withGoal.map(({ track, goal }) => trackRowView(track, goal));
    state.trackViews = Object.fromEntries(
      withGoal.map(({ track, goal }) => [
        track.id,
        trackDetailView(track, goal),
      ]),
    );
    state.trackGoalIds = Object.fromEntries(
      withGoal.flatMap(({ track, goal }) =>
        goal === undefined ? [] : [[track.id, goal.id]],
      ),
    );
    state.trackSourcesError = undefined;
    // The weekly pace check reads active tracks only, as the core's daily plan does: a paused or dropped track's goal stays out.
    state.paceGoals = withGoal.flatMap(({ track, goal }) =>
      goal === undefined || track.status !== "active" ? [] : paceGoalOf(goal),
    );
    state.tracks = {
      state: rows.length === 0 ? "empty" : "ready",
      rows: sortTrackRows(rows, sort, order),
      sort,
      order,
    };
  } catch {
    // A refused list leaves no pace entries: the last account's or last list's goals must not feed the weekly card.
    state.paceGoals = undefined;
    state.tracks = { state: "error", rows: [], sort, order };
  }
  draw();
}

/**
 * Loads the sources of a track's first goal (panel:goalSources) into its detail view as dated rows.
 * A refused read sets trackSourcesError, so the detail shows its could-not-load state, not an empty list.
 */
export async function loadTrackSources(
  state: PanelState,
  send: <T>(message: PanelMessage) => Promise<T>,
  draw: () => void,
  trackId: number,
): Promise<void> {
  const goalId = state.trackGoalIds?.[trackId];
  if (goalId === undefined || state.trackViews?.[trackId] === undefined) return;
  try {
    const sources = await send<GoalSource[]>({
      type: "panel:goalSources",
      trackId,
      goalId,
    });
    // The added date is the date part of the ISO timestamp added_at.
    const rows = sources.map((source) => ({
      label: source.label,
      added: source.added_at.slice(0, ISO_DATE_LENGTH),
    }));
    // Read the view after the await: a list reload during the fetch must not be overwritten with its old data.
    const view = state.trackViews?.[trackId];
    if (view === undefined) return;
    state.trackViews = {
      ...state.trackViews,
      [trackId]: { ...view, sources: rows },
    };
  } catch {
    state.trackSourcesError = { trackId };
  }
  draw();
}
