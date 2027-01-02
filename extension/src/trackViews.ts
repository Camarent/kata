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
import { renderReviewQuiz } from "./sidepanelReviewView";
import { GOAL_DATE_COPY,VELOCITY_WEEK_SUFFIX } from "./ui/strings";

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

/** Pace claims (early finish, too slow) need some progress: with none the core paces a goal fast, so no claim is made. */
function hasPaceClaim(goal: Goal | undefined): boolean {
  return goal !== undefined && goal.progress > 0;
}

/** The card's goal line: the goal name, then ` - ` and its deadline when it has one. */
function goalLineText(goal: Goal): string {
  return goal.deadline === null ? goal.name : `${goal.name} - ${goal.deadline}`;
}

/**
 * The pace in words for a dated goal with concepts and some progress: ahead, on track or behind, from the
 * core's pace field. Undefined for a goal without a date, without concepts or without progress.
 */
function paceText(goal: Goal | undefined): string | undefined {
  if (goal === undefined || goal.deadline === null || goal.total === 0 || !hasPaceClaim(goal)) return undefined;
  switch (goal.pace) {
    case "fast":
      return GOAL_DATE_COPY.ahead;
    case "ok":
      return GOAL_DATE_COPY.onTrack;
    case "slow":
      return GOAL_DATE_COPY.behind;
    default:
      return undefined;
  }
}

/** One track as the Tracks tab draws it: its first goal's line, progress and pace; no goal leaves them empty. */
export function trackRowView(track: Track, goal?: Goal): TrackRowView {
  const pace = paceText(goal);
  return {
    id: track.id,
    name: track.name,
    ...(goal === undefined ? {} : { goalLine: goalLineText(goal) }),
    ...(pace === undefined ? {} : { paceText: pace }),
    progress: goalProgressText(goal),
    progressPercent:
      goal === undefined ? null : Math.round(goal.progress * PERCENT),
    velocity: goalVelocityText(goal),
    tooSlow: hasPaceClaim(goal) && goal?.pace === "slow",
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
  const pace = paceText(goal);
  return {
    name: track.name,
    goal: goal?.name ?? "",
    deadline: goal === undefined ? track.deadline : (goal.deadline ?? ""),
    progress: goalProgressText(goal),
    progressPercent:
      goal === undefined ? null : Math.round(goal.progress * PERCENT),
    velocity: goalVelocityText(goal),
    ...(pace === undefined ? {} : { paceText: pace }),
    finishEarly: hasPaceClaim(goal) && goal?.pace === "fast",
    tooSlow: hasPaceClaim(goal) && goal?.pace === "slow",
    dropReason: null,
    sources: [],
  };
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
    const goalDateFailed =
      state.goalDateFailed?.trackId === trackId ? state.goalDateFailed : undefined;
    return routeScreen(
      "track-detail",
      {
        state: screenState,
        trackId,
        track,
        serverDown,
        hasGoal: state.trackGoalIds?.[trackId] !== undefined,
        generateNotice: state.trackPathNotice?.trackId === trackId ? state.trackPathNotice.text : undefined,
        deleteFailed: state.trackDeleteFailed === true,
        goalDateError: goalDateFailed !== undefined,
        goalDateDraft: goalDateFailed?.deadline,
      },
      handlers.trackDetail,
    );
  }
  if (
    state.trackScreen?.kind === "source-add" &&
    handlers.sourceAdd !== undefined
  ) {
    return routeScreen(
      "source-add",
      { status: state.sourceAddStatus ?? "idle", reason: state.trackScreen.reason, draft: state.sourceAddDraft },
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
        leftOut: state.trackScreen.leftOut,
        addFailed: state.trackScreen.addFailed,
      },
      handlers.sourceConfirm,
    );
  }
  if (state.trackScreen?.kind === "quiz" && handlers.quizRun !== undefined) {
    // Until the mini quiz is requested the run has no state; it shows the loading line.
    return renderReviewQuiz(
      state.reviewQuiz ?? { status: "loading" },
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
