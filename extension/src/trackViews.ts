import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import type { Goal, Track } from "./coreClientTypes";
import type { TrackDetailView } from "./ui/panel/trackDetail";
import type {
  TrackRowView,
  TrackScreenState,
  TrackSortKey,
  TracksTabProps,
} from "./ui/panel/tracksTab";
import type { SortOrder } from "./ui/sortControl";
import { routeScreen } from "./ui/panel/router";
import { sortRows } from "./ui/panel/sortRows";
import { VELOCITY_WEEK_SUFFIX } from "./ui/strings";

/** Scale of a progress fraction to a percentage. */
const PERCENT = 100;
/** Days in a week, to turn a per-day velocity into a per-week one. */
const DAYS_PER_WEEK = 7;

/** Progress text: the known share of the goal's concepts, as a percentage; empty without a goal. */
function goalProgressText(goal: Goal | undefined): string {
  return goal === undefined ? "" : `${Math.round(goal.progress * PERCENT)}%`;
}

/** Velocity text: concepts gained per week to one decimal (`0.4 / week`); empty without a goal. */
function goalVelocityText(goal: Goal | undefined): string {
  return goal === undefined
    ? ""
    : `${(goal.velocity_per_day * DAYS_PER_WEEK).toFixed(1)}${VELOCITY_WEEK_SUFFIX}`;
}

/** The card's goal line: the goal name, then ` - ` and its deadline when it has one. */
function goalLineText(goal: Goal): string {
  return goal.deadline === null ? goal.name : `${goal.name} - ${goal.deadline}`;
}

/** One track as the Tracks tab draws it: its first goal's line, progress and pace; no goal leaves them empty. */
export function trackRowView(track: Track, goal?: Goal): TrackRowView {
  return {
    id: track.id,
    name: track.name,
    ...(goal === undefined ? {} : { goalLine: goalLineText(goal) }),
    progress: goalProgressText(goal),
    progressPercent:
      goal === undefined ? null : Math.round(goal.progress * PERCENT),
    velocity: goalVelocityText(goal),
    tooSlow: goal?.pace === "slow",
    added: track.created_at,
    priority: track.priority,
  };
}

/**
 * One track as the detail screen draws it, with its first goal's name, deadline, progress, velocity and pace.
 * Without a goal the goal fields stay empty and the track deadline stands in. Sources are not in the track;
 * they load when the detail opens (loadTrackSources).
 */
export function trackDetailView(track: Track, goal?: Goal): TrackDetailView {
  return {
    name: track.name,
    goal: goal?.name ?? "",
    deadline: goal === undefined ? track.deadline : (goal.deadline ?? ""),
    progress: goalProgressText(goal),
    progressPercent:
      goal === undefined ? null : Math.round(goal.progress * PERCENT),
    velocity: goalVelocityText(goal),
    finishEarly: goal?.pace === "fast",
    tooSlow: goal?.pace === "slow",
    dropReason: null,
    sources: [],
  };
}

/**
 * Rows in the order the sort key asks for, direct or inverse. Name sorts by text, added by the core
 * created_at, relevance by the core priority; viewed has no field and keeps the core order.
 * Rows missing the key's field keep their place at the end of the direct order.
 */
export function sortTrackRows(
  rows: TrackRowView[],
  sort: TrackSortKey,
  order: SortOrder = "direct",
): TrackRowView[] {
  return sortRows(rows, trackComparator(sort), order);
}

/** Comparator for one sort key; a missing field sorts after every present one. */
function trackComparator(
  sort: TrackSortKey,
): (a: TrackRowView, b: TrackRowView) => number {
  if (sort === "name") return (a, b) => a.name.localeCompare(b.name);
  if (sort === "added")
    return (a, b) =>
      compareMissingLast(a.added, b.added, (x, y) => x.localeCompare(y));
  if (sort === "relevance")
    return (a, b) =>
      compareMissingLast(a.priority, b.priority, (x, y) => x - y);
  return () => 0;
}

/** Compares two optional values; an undefined value sorts after a defined one. */
function compareMissingLast<T>(
  a: T | undefined,
  b: T | undefined,
  compare: (x: T, y: T) => number,
): number {
  if (a === undefined || b === undefined)
    return (a === undefined ? 1 : 0) - (b === undefined ? 1 : 0);
  return compare(a, b);
}

/** Tracks tab: the state the panel holds (loading until the panel:tracks reply arrives), with its rows. */
export function renderTracksView(
  state: PanelState,
  handlers: PanelHandlers,
): HTMLElement {
  if (
    state.trackScreen?.kind === "detail" &&
    handlers.trackDetail !== undefined
  ) {
    const trackId = state.trackScreen.trackId;
    const track = state.trackViews?.[trackId] ?? null;
    const serverDown = state.link?.serverUp === false;
    const screenState: TrackScreenState =
      state.trackSourcesError?.trackId === trackId
        ? "error"
        : track === null
          ? "loading"
          : "ready";
    return routeScreen(
      "track-detail",
      { state: screenState, track, serverDown },
      handlers.trackDetail,
    );
  }
  if (
    state.trackScreen?.kind === "source-add" &&
    handlers.sourceAdd !== undefined
  ) {
    return routeScreen(
      "source-add",
      { status: state.sourceAddStatus ?? "idle" },
      handlers.sourceAdd,
    );
  }
  if (
    state.trackScreen?.kind === "source-confirm" &&
    handlers.sourceConfirm !== undefined
  ) {
    return routeScreen(
      "source-confirm-tree",
      {
        tree: state.trackScreen.tree,
        failed: state.trackScreen.failed,
        reason: state.trackScreen.reason,
        addFailed: state.trackScreen.addFailed,
      },
      handlers.sourceConfirm,
    );
  }
  if (state.trackScreen?.kind === "quiz" && handlers.quizRun !== undefined) {
    // No quiz questions are loaded yet, so the run shows its loading line.
    return routeScreen(
      "quiz-run",
      { state: "loading", index: 0, total: 0 },
      handlers.quizRun,
    );
  }
  if (
    state.trackScreen?.kind === "create" &&
    handlers.trackCreate !== undefined
  ) {
    return routeScreen("track-create", { state: "form" }, handlers.trackCreate);
  }
  const props: TracksTabProps = state.tracks ?? {
    state: "loading",
    rows: [],
    sort: "name",
  };
  const actions = {
    onOpen: (trackId: number) => handlers.onOpenTrack?.(trackId),
    onNew: () => handlers.onNewTrack?.(),
    onSort: (sort: TrackSortKey, order: SortOrder) =>
      handlers.onSortTracks?.(sort, order),
  };
  return routeScreen("tracks-tab", props, actions);
}
