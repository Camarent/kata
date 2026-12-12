import type { PanelMessage } from "./messages";
import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import type { DecisionPoint, Goal, GoalList, GoalSource, Track, TrackPage } from "./coreClientTypes";
import { showExamScreen } from "./sidepanelExamMode";
import { userMessage } from "./ui/userMessage";
import type { TrackDetailView } from "./ui/panel/trackDetail";
import type { TrackCreateHandlers } from "./ui/panel/trackCreate";
import type { TrackRowView, TrackScreenState, TrackSortKey, TracksTabProps } from "./ui/panel/tracksTab";
import type { SortOrder } from "./ui/sortControl";
import { routeScreen } from "./ui/panel/router";
import { sortRows } from "./ui/panel/sortRows";
import { MISSING_LIST_PREFIX, VELOCITY_WEEK_SUFFIX } from "./ui/strings";

/** Scale of a progress fraction to a percentage. */
const PERCENT = 100;
/** Days in a week, to turn a per-day velocity into a per-week one. */
const DAYS_PER_WEEK = 7;
/** Length of the date part of an ISO timestamp (`YYYY-MM-DD`). */
const ISO_DATE_LENGTH = 10;

/** Progress text: the known share of the goal's concepts, as a percentage; empty without a goal. */
function goalProgressText(goal: Goal | undefined): string {
  return goal === undefined ? "" : `${Math.round(goal.progress * PERCENT)}%`;
}

/** Velocity text: concepts gained per week to one decimal (`0.4 / week`); empty without a goal. */
function goalVelocityText(goal: Goal | undefined): string {
  return goal === undefined ? "" : `${(goal.velocity_per_day * DAYS_PER_WEEK).toFixed(1)}${VELOCITY_WEEK_SUFFIX}`;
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
    progressPercent: goal === undefined ? null : Math.round(goal.progress * PERCENT),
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
    progressPercent: goal === undefined ? null : Math.round(goal.progress * PERCENT),
    velocity: goalVelocityText(goal),
    finishEarly: goal?.pace === "fast",
    tooSlow: goal?.pace === "slow",
    dropReason: null,
    sources: [],
  };
}

/** The first goal of a track; undefined when the goals call is refused or the track has none. */
async function firstGoal(send: <T>(message: PanelMessage) => Promise<T>, trackId: number): Promise<Goal | undefined> {
  try {
    const goals = await send<Goal[]>({ type: "panel:goals", trackId });
    return goals[0];
  } catch {
    return undefined;
  }
}

/**
 * Rows in the order the sort key asks for, direct or inverse. Name sorts by text, added by the core
 * created_at, relevance by the core priority; viewed has no field and keeps the core order.
 * Rows missing the key's field keep their place at the end of the direct order.
 */
export function sortTrackRows(rows: TrackRowView[], sort: TrackSortKey, order: SortOrder = "direct"): TrackRowView[] {
  return sortRows(rows, trackComparator(sort), order);
}

/** Comparator for one sort key; a missing field sorts after every present one. */
function trackComparator(sort: TrackSortKey): (a: TrackRowView, b: TrackRowView) => number {
  if (sort === "name") return (a, b) => a.name.localeCompare(b.name);
  if (sort === "added") return (a, b) => compareMissingLast(a.added, b.added, (x, y) => x.localeCompare(y));
  if (sort === "relevance") return (a, b) => compareMissingLast(a.priority, b.priority, (x, y) => x - y);
  return () => 0;
}

/** Compares two optional values; an undefined value sorts after a defined one. */
function compareMissingLast<T>(a: T | undefined, b: T | undefined, compare: (x: T, y: T) => number): number {
  if (a === undefined || b === undefined) return (a === undefined ? 1 : 0) - (b === undefined ? 1 : 0);
  return compare(a, b);
}

/**
 * Loads the Tracks tab from the panel:tracks reply, then each track's first goal (panel:goals); a refused
 * goals call leaves that track without a goal. A refused list shows the could-not-load state.
 * Bound: goals are read only for the tracks of the one page panel:tracks returns, never for the whole track history.
 * Cost: one core GET per track per reload, run in parallel, so a page of N tracks costs N goal reads.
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
    const goals = await Promise.all(page.items.map((track) => firstGoal(send, track.id)));
    const withGoal = page.items.map((track, index) => ({
      track,
      goal: goals[index],
    }));
    const rows = withGoal.map(({ track, goal }) => trackRowView(track, goal));
    state.trackViews = Object.fromEntries(withGoal.map(({ track, goal }) => [track.id, trackDetailView(track, goal)]));
    state.trackGoalIds = Object.fromEntries(
      withGoal.flatMap(({ track, goal }) => (goal === undefined ? [] : [[track.id, goal.id]])),
    );
    state.trackSourcesError = undefined;
    state.tracks = {
      state: rows.length === 0 ? "empty" : "ready",
      rows: sortTrackRows(rows, sort, order),
      sort,
      order,
    };
  } catch {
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

/** Steps between the track screens: back to the list, open add-source or quiz from the detail, back to the detail. */
export function trackScreenNav(
  state: PanelState,
  draw: () => void,
): {
  backFromTrack: () => void;
  openFromDetail: (kind: "source-add" | "quiz") => void;
  backToDetail: () => void;
} {
  /** Track the detail, add-source or quiz screen belongs to; undefined when no such screen is open. */
  const shownTrackId = (): number | undefined => {
    const screen = state.trackScreen;
    return screen === undefined || screen === null || screen.kind === "create" ? undefined : screen.trackId;
  };
  return {
    backFromTrack: () => {
      state.trackScreen = null;
      draw();
    },
    openFromDetail: (kind) => {
      const trackId = shownTrackId();
      if (trackId === undefined) return;
      state.trackScreen = { kind, trackId };
      draw();
    },
    backToDetail: () => {
      const trackId = shownTrackId();
      state.trackScreen = trackId === undefined ? null : { kind: "detail", trackId };
      draw();
    },
  };
}

/** What the create-track form needs from the panel: its state, the panel message sender, the list reload and the back step. */
export interface TrackCreateDeps {
  state: PanelState;
  send: <T>(message: PanelMessage) => Promise<T>;
  loadTracks: () => Promise<void>;
  onCancel: () => void;
}

/**
 * Create-track form handlers: save sends the track, then its goal when the form has a goal name or a deadline,
 * then the list reloads; cancel goes back. A refused call rejects, so the form shows its error line and stays open.
 */
export function trackCreateHandlers(deps: TrackCreateDeps): TrackCreateHandlers {
  return {
    // The core takes only a name and deadline for a track; a goal takes its own name (the track name when none is typed).
    async onCreate(input) {
      const trackId =
        deps.state.trackCreated?.trackId ??
        (
          await deps.send<Track>({
            type: "panel:createTrack",
            input: { name: input.name, deadline: input.deadline },
          })
        ).id;
      deps.state.trackCreated = { trackId };
      const goalName = input.goal.trim();
      if (goalName !== "" || input.deadline !== "") {
        await deps.send<Goal>({
          type: "panel:createGoal",
          trackId,
          input: {
            name: goalName === "" ? input.name : goalName,
            deadline: input.deadline === "" ? null : input.deadline,
          },
        });
      }
      deps.state.trackCreated = undefined;
      deps.state.trackScreen = null;
      await deps.loadTracks();
    },
    onCancel() {
      deps.state.trackCreated = undefined;
      deps.onCancel();
    },
  };
}

/** What the track screen handlers need from the panel: its state, message sender, redraw and the course generate step. */
export interface TrackHandlerDeps {
  state: PanelState;
  send: <T>(message: PanelMessage) => Promise<T>;
  draw: () => void;
  openCourseGenerate: () => void;
}

/** The track screen handlers (quiz run included) and the Tracks tab reload. */
export type TrackHandlers = Pick<
  PanelHandlers,
  | "trackDetail"
  | "sourceAdd"
  | "trackCreate"
  | "quizRun"
  | "onLoadTracks"
  | "onGetTrack"
  | "onCreateTrack"
  | "onPatchTrack"
  | "onDeleteTrack"
  | "onAddDecisionPoint"
  | "onOpenExamEntry"
> & {
  onOpenTrack: (trackId: number) => void;
  onNewTrack: () => void;
  onSortTracks: (sort: TrackSortKey, order: SortOrder) => void;
  reloadTracks: () => Promise<void>;
};

/**
 * Track screen handlers: open a track, new track, sort, the detail (sources, goal list, quiz, course, exam
 * entry), add-source and the create form. Each handler changes the panel state, then redraws.
 */
export function trackHandlers(deps: TrackHandlerDeps): TrackHandlers {
  const { state, send, draw, openCourseGenerate } = deps;
  const { backFromTrack, openFromDetail, backToDetail } = trackScreenNav(state, draw);

  /** Reloads the Tracks list; an open detail reloads its own sources, since the list reload drops them. */
  const reloadTracks = async (): Promise<void> => {
    await loadTrackList(state, send, draw);
    const screen = state.trackScreen;
    if (screen?.kind === "detail") await loadTrackSources(state, send, draw, screen.trackId);
  };

  /**
   * Create list from missing concepts: one list on the detail's track goal (panel:createGoalList). The list
   * is named with the prototype's "Missing: " prefix followed by the track name. A track with no goal has
   * nothing to list; its button is disabled. A refused call (for example a duplicate name) shows its message
   * on the status line.
   */
  async function createListFromDetail(): Promise<void> {
    const screen = state.trackScreen;
    if (screen == null || screen.kind === "create") return;
    const { trackId } = screen;
    const goalId = state.trackGoalIds?.[trackId];
    const view = state.trackViews?.[trackId];
    if (goalId === undefined || view === undefined) return;
    try {
      await send<GoalList>({
        type: "panel:createGoalList",
        trackId,
        goalId,
        input: { name: `${MISSING_LIST_PREFIX}${view.name}` },
      });
    } catch (err) {
      state.status = { kind: "notice", text: userMessage(err) };
      draw();
    }
  }

  /** Opens the exam result entry form from the track detail screen. */
  function openExamEntry(): void {
    // The entry form draws in the Settings tab, so opening it from the panel selects that tab.
    // Review state is cleared too: from the Review tab it would otherwise keep the Review screen up.
    showExamScreen(state, { kind: "entry", failed: false });
    draw();
  }

  /** Finish or Stop: a Review quiz run closes back to the Review tab; otherwise the track detail is shown again. */
  const closeQuizRun = (): void => {
    if (state.reviewQuiz != null) {
      state.reviewQuiz = null;
      draw();
      return;
    }
    backToDetail();
  };

  return {
    onOpenTrack(trackId: number) {
      state.trackScreen = { kind: "detail", trackId };
      state.trackSourcesError = undefined;
      draw();
      void loadTrackSources(state, send, draw, trackId);
    },

    onNewTrack() {
      state.trackScreen = { kind: "create" };
      state.trackCreated = undefined;
      draw();
    },

    onSortTracks(sort: TrackSortKey, order: SortOrder) {
      if (state.tracks === undefined) return;
      state.tracks = {
        ...state.tracks,
        sort,
        order,
        rows: sortTrackRows(state.tracks.rows, sort, order),
      };
      draw();
    },

    trackDetail: {
      onBack: backFromTrack,
      onAddSource: () => openFromDetail("source-add"),
      onCreateList: () => {
        void createListFromDetail();
      },
      onQuiz: () => openFromDetail("quiz"),
      onGenerateCourse: () => {
        state.trackScreen = null;
        state.tab = "courses";
        openCourseGenerate();
      },
      onExamEntry: openExamEntry,
    },
    sourceAdd: {
      // Paste, file, page, course and the submit are not wired yet: the screen only routes here.
      onPasteText: () => {},
      onChooseFile: () => {},
      onUsePage: () => {},
      onUseCourse: () => {},
      onAddSource: () => {},
      onCancel: backToDetail,
    },
    trackCreate: trackCreateHandlers({
      state,
      send,
      loadTracks: reloadTracks,
      onCancel: backFromTrack,
    }),
    onLoadTracks: (opts) =>
      send<TrackPage>({
        type: "panel:tracks",
        limit: opts?.limit,
        beforeId: opts?.beforeId,
      }),
    onGetTrack: (trackId) => send<Track>({ type: "panel:getTrack", trackId }),
    onCreateTrack: (input) => send<Track>({ type: "panel:createTrack", input }),
    onPatchTrack: (trackId, patch) => send<Track>({ type: "panel:patchTrack", trackId, patch }),
    onDeleteTrack: (trackId) => send<void>({ type: "panel:deleteTrack", trackId }),
    onAddDecisionPoint: (trackId, input) => send<DecisionPoint>({ type: "panel:addDecisionPoint", trackId, input }),
    onOpenExamEntry: openExamEntry,
    quizRun: {
      // Next moves through a Review quiz run; the track quiz run has no questions yet, so Next does nothing there.
      onNext: () => {
        const run = state.reviewQuiz;
        if (run == null || run.index + 1 >= run.questions.length) return;
        state.reviewQuiz = { ...run, index: run.index + 1 };
        draw();
      },
      onFinish: closeQuizRun,
      onStop: closeQuizRun,
    },
    reloadTracks,
  };
}

/** Tracks tab: the state the panel holds (loading until the panel:tracks reply arrives), with its rows. */
export function renderTracksView(state: PanelState, handlers: PanelHandlers): HTMLElement {
  if (state.trackScreen?.kind === "detail" && handlers.trackDetail !== undefined) {
    const trackId = state.trackScreen.trackId;
    const track = state.trackViews?.[trackId] ?? null;
    const serverDown = state.link?.serverUp === false;
    const screenState: TrackScreenState =
      state.trackSourcesError?.trackId === trackId ? "error" : track === null ? "loading" : "ready";
    return routeScreen("track-detail", { state: screenState, track, serverDown }, handlers.trackDetail);
  }
  if (state.trackScreen?.kind === "source-add" && handlers.sourceAdd !== undefined) {
    return routeScreen("source-add", { status: "idle" }, handlers.sourceAdd);
  }
  if (state.trackScreen?.kind === "quiz" && handlers.quizRun !== undefined) {
    // No quiz questions are loaded yet, so the run shows its loading line.
    return routeScreen("quiz-run", { state: "loading", index: 0, total: 0 }, handlers.quizRun);
  }
  if (state.trackScreen?.kind === "create" && handlers.trackCreate !== undefined) {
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
    onSort: (sort: TrackSortKey, order: SortOrder) => handlers.onSortTracks?.(sort, order),
  };
  return routeScreen("tracks-tab", props, actions);
}
