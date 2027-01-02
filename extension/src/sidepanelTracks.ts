import type { PanelMessage } from "./messages";
import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import { chooseQuizAnswer, loadMiniQuiz, markQuizConceptKnown, nextQuizQuestion, openTrackScope } from "./sidepanelMiniQuiz";
import type {
  DecisionPoint,
  Goal,
  GoalList,
  Track,
  TrackPage,
} from "./coreClientTypes";
import { showExamScreen } from "./sidepanelExamMode";
import { userMessage } from "./ui/userMessage";
import { defaultReadSource, sourceAddHandlers } from "./sidepanelSourceAdd";
import type { TrackCreateHandlers } from "./ui/panel/trackCreate";
import type { TrackSortKey } from "./ui/panel/tracksTab";
import type { SortOrder } from "./ui/sortControl";
import { MISSING_LIST_PREFIX } from "./ui/strings";
import { sortTrackRows } from "./sidepanelTrackSort";
import type { TrackTreeInput } from "./trackTree";
import { loadTrackList, loadTrackSources } from "./trackSources";
import { pickTextFile, type PickedTextFile } from "./sourcePickers";
import { applyThenReload } from "./panelApply";
import { completeFirstRunStep } from "./firstRun";
import type { StorageArea } from "./tokenStore";
import { CoreHttpError } from "./coreClientErrors";
import { PLAN_REFUSAL_COPY } from "./ui/panel/pathCopy";

/** The line Generate course shows for a refused or failed planPath: the plain-words copy of its code, else the generic line. */
function planRefusalText(err: unknown): string {
  const code = err instanceof CoreHttpError ? err.code : undefined;
  const copy = code === undefined ? undefined : PLAN_REFUSAL_COPY[code];
  return copy ?? userMessage(err);
}

/** Steps between the track screens: back to the list, open add-source or quiz from the detail, back to the detail. */
function trackScreenNav(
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
    return screen === undefined || screen === null || screen.kind === "create"
      ? undefined
      : screen.trackId;
  };
  return {
    backFromTrack: () => {
      state.trackScreen = null;
      state.sourceAddStatus = undefined;
      state.sourceAddDraft = undefined;
      draw();
    },
    openFromDetail: (kind) => {
      const trackId = shownTrackId();
      if (trackId === undefined) return;
      state.trackScreen = { kind, trackId };
      // Opening add-source from the detail starts with its paste box closed.
      state.sourceAddDraft = undefined;
      draw();
    },
    backToDetail: () => {
      const trackId = shownTrackId();
      state.trackScreen =
        trackId === undefined ? null : { kind: "detail", trackId };
      state.sourceAddStatus = undefined;
      state.sourceAddDraft = undefined;
      draw();
    },
  };
}

/** What the create-track form needs from the panel: its state, the panel message sender, the list reload, the back step and local storage. */
interface TrackCreateDeps {
  state: PanelState;
  send: <T>(message: PanelMessage) => Promise<T>;
  loadTracks: () => Promise<void>;
  onCancel: () => void;
  /** Local storage where the first-run record is kept; absent in tests that store no record. */
  area?: StorageArea;
}

/**
 * Create-track form handlers: save sends the track, then its goal when the form has a goal name or a deadline,
 * then the list reloads; cancel goes back. A goal saved with a date also marks the first-run goal step.
 * A refused call rejects, so the form shows its error line and stays open.
 */
export function trackCreateHandlers(
  deps: TrackCreateDeps,
): TrackCreateHandlers {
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
        if (input.deadline !== "" && deps.area !== undefined && deps.state.firstRun != null)
          deps.state.firstRun = await completeFirstRunStep(deps.area, "goal");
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
interface TrackHandlerDeps {
  state: PanelState;
  send: <T>(message: PanelMessage) => Promise<T>;
  draw: () => void;
  /** Plans the path of a goal and opens its outline (the sidepanelPath handler); a refused call rejects. */
  onPlanPath: (trackId: number, goalId: number) => Promise<void>;
  /**
   * Reads a pasted source's concepts as area, topic and concept rows for the confirm screen, for one track.
   * The default sends panel:readTrackSource, and the core route reads the source; the body is cut to
   * SOURCE_READ_MAX_CHARS there. A failed read rejects, and the confirm screen shows its failed line.
   */
  readSource?: (trackId: number, body: string) => Promise<readonly TrackTreeInput[]>;
  /** Opens the browser file chooser for one text file; the default is pickTextFile. */
  pickFile?: () => Promise<PickedTextFile | null>;
  /** Local storage where the first-run record is kept; absent in tests that store no record. */
  area?: StorageArea;
}

/** The track screen handlers (quiz run included) and the Tracks tab reload. */
type TrackHandlers = Pick<
  PanelHandlers,
  | "trackDetail"
  | "sourceAdd"
  | "sourceConfirm"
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
  const { state, send, draw, onPlanPath, area } = deps;
  const readSource = deps.readSource ?? defaultReadSource(send);
  const pickFile = deps.pickFile ?? pickTextFile;
  const { backFromTrack, openFromDetail, backToDetail } = trackScreenNav(
    state,
    draw,
  );
  const addSource = sourceAddHandlers({
    state,
    send,
    draw,
    backToDetail,
    readSource,
    pickFile,
  });

  /** Reloads the Tracks list; an open detail reloads its own sources, since the list reload drops them. */
  const reloadTracks = async (): Promise<void> => {
    await loadTrackList(state, send, draw);
    const screen = state.trackScreen;
    if (screen?.kind === "detail")
      await loadTrackSources(state, send, draw, screen.trackId);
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

  /**
   * Generate course on the detail: plans the path of the track's goal (onPlanPath), then leaves the detail so the
   * outline shows on the Goals tab. Nothing is sent without a goal or with the server down. A refusal or a lost
   * core stays on the detail and sets its line there (trackPathNotice).
   */
  async function generateCourseFromDetail(): Promise<void> {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "detail") return;
    const { trackId } = screen;
    const goalId = state.trackGoalIds?.[trackId];
    if (goalId === undefined || state.link?.serverUp === false) return;
    state.trackPathNotice = undefined;
    try {
      await onPlanPath(trackId, goalId);
    } catch (err) {
      state.trackPathNotice = { trackId, text: planRefusalText(err) };
      draw();
      return;
    }
    if (state.trackScreen?.kind === "detail" && state.trackScreen.trackId === trackId) state.trackScreen = null;
    draw();
  }

  /**
   * Deletes the track with trackId after its confirm and undo window (panel:deleteTrack). The id comes from the
   * click, so a screen change inside the undo window does not redirect the delete. Success leaves the detail
   * when it still shows this track and reloads the Tracks list without it. A refused delete sets the error line
   * on that detail only.
   */
  async function deleteTrackFromDetail(trackId: number): Promise<void> {
    const showsTrack = (): boolean =>
      state.trackScreen?.kind === "detail" && state.trackScreen.trackId === trackId;
    try {
      await send<void>({ type: "panel:deleteTrack", trackId });
    } catch {
      if (showsTrack()) {
        state.trackDeleteFailed = true;
        draw();
      }
      return;
    }
    if (showsTrack()) {
      state.trackDeleteFailed = false;
      state.trackScreen = null;
    }
    await reloadTracks();
    draw();
  }

  /**
   * Saves the goal date typed on the detail: a goal gets it with panel:setGoalDeadline, an emptied field clears
   * it with null. A track without a goal gets one (panel:createGoal, named with the track name) only when a date
   * is typed, so an emptied field on it sends nothing. A refused save keeps the typed date and sets the error
   * line on that detail only.
   */
  async function saveGoalDateFromDetail(trackId: number, deadline: string): Promise<void> {
    const goalId = state.trackGoalIds?.[trackId];
    const showsTrack = (): boolean =>
      state.trackScreen?.kind === "detail" && state.trackScreen.trackId === trackId;
    try {
      if (goalId !== undefined) {
        await send<Goal>({
          type: "panel:setGoalDeadline",
          trackId,
          goalId,
          deadline: deadline === "" ? null : deadline,
        });
      } else {
        const name = state.trackViews?.[trackId]?.name;
        if (deadline === "" || name === undefined) {
          // Nothing is sent here, so drop an earlier refused save's error line before the return.
          state.goalDateFailed = undefined;
          draw();
          return;
        }
        await send<Goal>({
          type: "panel:createGoal",
          trackId,
          input: { name, deadline },
        });
      }
    } catch {
      if (showsTrack()) {
        state.goalDateFailed = { trackId, deadline };
        draw();
      }
      return;
    }
    // A dated goal completes the goal step; an emptied field clears a goal and completes nothing.
    if (deadline !== "" && area !== undefined && state.firstRun != null)
      state.firstRun = await completeFirstRunStep(area, "goal");
    state.goalDateFailed = undefined;
    await reloadTracks();
    draw();
  }

  /** Opens the exam result entry form from the track detail screen. */
  function openExamEntry(): void {
    // The entry form draws in the Settings tab, so opening it from the panel selects that tab.
    // Review state is cleared too: from the Review tab it would otherwise keep the Review screen up.
    showExamScreen(state, { kind: "entry", failed: false });
    draw();
  }

  /** Finish or Stop: a track quiz run closes back to the track detail, whatever tab is open; a Review quiz run closes to the Review tab. */
  const closeQuizRun = (): void => {
    state.reviewQuiz = null;
    if (state.trackScreen?.kind === "quiz") {
      backToDetail();
      return;
    }
    draw();
  };

  return {
    onOpenTrack(trackId: number) {
      state.trackScreen = { kind: "detail", trackId };
      state.trackSourcesError = undefined;
      state.trackDeleteFailed = false;
      state.goalDateFailed = undefined;
      draw();
      void loadTrackSources(state, send, draw, trackId);
    },

    onNewTrack() {
      state.trackScreen = { kind: "create" };
      state.trackCreated = undefined;
      draw();
    },

    onSortTracks(sort: TrackSortKey, order: SortOrder) {
      const tracks = state.tracks;
      if (tracks === undefined) return;
      // No reload: the apply and draw run synchronously before the helper returns.
      void applyThenReload(draw, () => {
        state.tracks = {
          ...tracks,
          sort,
          order,
          rows: sortTrackRows(tracks.rows, sort, order),
        };
      });
    },

    trackDetail: {
      onBack: backFromTrack,
      onAddSource: () => openFromDetail("source-add"),
      onCreateList: () => {
        void createListFromDetail();
      },
      onQuiz: () => {
        openFromDetail("quiz");
        void loadMiniQuiz(state, send, draw, openTrackScope(state));
      },
      onGenerateCourse: () => {
        void generateCourseFromDetail();
      },
      onExamEntry: openExamEntry,
      onSaveGoalDate: (deadline) => {
        const trackId = state.trackScreen?.kind === "detail" ? state.trackScreen.trackId : undefined;
        if (trackId !== undefined) void saveGoalDateFromDetail(trackId, deadline);
      },
      onDeleteTrack: (trackId) => {
        void deleteTrackFromDetail(trackId);
      },
    },
    ...addSource,
    trackCreate: trackCreateHandlers({
      state,
      send,
      loadTracks: reloadTracks,
      onCancel: backFromTrack,
      area,
    }),
    onLoadTracks: (opts) =>
      send<TrackPage>({
        type: "panel:tracks",
        limit: opts?.limit,
        beforeId: opts?.beforeId,
      }),
    onGetTrack: (trackId) => send<Track>({ type: "panel:getTrack", trackId }),
    onCreateTrack: (input) => send<Track>({ type: "panel:createTrack", input }),
    onPatchTrack: (trackId, patch) =>
      send<Track>({ type: "panel:patchTrack", trackId, patch }),
    onDeleteTrack: (trackId) =>
      send<void>({ type: "panel:deleteTrack", trackId }),
    onAddDecisionPoint: (trackId, input) =>
      send<DecisionPoint>({ type: "panel:addDecisionPoint", trackId, input }),
    onOpenExamEntry: openExamEntry,
    quizRun: {
      onChoose: (choice) => chooseQuizAnswer(state, send, draw, choice),
      onNext: () => nextQuizQuestion(state, draw),
      onMarkKnown: (conceptId) => markQuizConceptKnown(state, send, draw, conceptId),
      onFinish: closeQuizRun,
      onStop: closeQuizRun,
      onRetry: () => void loadMiniQuiz(state, send, draw, state.reviewQuiz?.scope),
    },
    reloadTracks,
  };
}
