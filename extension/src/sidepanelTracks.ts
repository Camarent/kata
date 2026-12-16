import type { PanelMessage } from "./messages";
import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import type {
  DecisionPoint,
  Goal,
  GoalList,
  Track,
  TrackPage,
} from "./coreClientTypes";
import { showExamScreen } from "./sidepanelExamMode";
import { userMessage } from "./ui/userMessage";
import { failureMessage } from "./ui/failureMessages";
import { CoreHttpError } from "./coreClientErrors";
import type { TrackCreateHandlers } from "./ui/panel/trackCreate";
import type { TrackSortKey } from "./ui/panel/tracksTab";
import type { SortOrder } from "./ui/sortControl";
import { MISSING_LIST_PREFIX } from "./ui/strings";
import { sortTrackRows } from "./trackViews";
import {
  buildTree,
  removeNode,
  selectedConceptIds,
  type TrackTreeInput,
  type TrackTreePath,
} from "./trackTree";
import { loadTrackList, loadTrackSources } from "./trackSources";
import { pickTextFile, type PickedTextFile } from "./sourcePickers";
import { SOURCE_READ_MAX_CHARS } from "./coreClientSourceRead";

/** A picked source before its confirm screen: the text, where it came from, and the file name or page address. */
interface PickedSource {
  text: string;
  sourceKind: "file" | "page";
  label: string;
}

/** Longest source label sent: NAME_LIMIT of the core goals route module. */
const SOURCE_LABEL_LIMIT = 200;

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
    return screen === undefined || screen === null || screen.kind === "create"
      ? undefined
      : screen.trackId;
  };
  return {
    backFromTrack: () => {
      state.trackScreen = null;
      state.sourceAddStatus = undefined;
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
      state.trackScreen =
        trackId === undefined ? null : { kind: "detail", trackId };
      state.sourceAddStatus = undefined;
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
  /**
   * Reads a pasted source's concepts as area, topic and concept rows for the confirm screen, for one track.
   * The default sends panel:readTrackSource, and the core route reads the source; the body is cut to
   * SOURCE_READ_MAX_CHARS there. A failed read rejects, and the confirm screen shows its failed line.
   */
  readSource?: (trackId: number, body: string) => Promise<readonly TrackTreeInput[]>;
  /** Opens the browser file chooser for one text file; the default is pickTextFile. */
  pickFile?: () => Promise<PickedTextFile | null>;
}

/** The track screen handlers (quiz run included) and the Tracks tab reload. */
export type TrackHandlers = Pick<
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
 * Fixed user copy for a failed source read. A core refusal with a failure code maps through the failure
 * table; any other error maps through userMessage. Never returns the error's own message.
 */
function readFailureReason(err: unknown): string {
  if (err instanceof CoreHttpError && err.code !== undefined) return failureMessage(err.code).message;
  return userMessage(err);
}

/**
 * Track screen handlers: open a track, new track, sort, the detail (sources, goal list, quiz, course, exam
 * entry), add-source and the create form. Each handler changes the panel state, then redraws.
 */
export function trackHandlers(deps: TrackHandlerDeps): TrackHandlers {
  const { state, send, draw, openCourseGenerate } = deps;
  const readSource =
    deps.readSource ??
    ((trackId: number, body: string) =>
      send<readonly TrackTreeInput[]>({
        type: "panel:readTrackSource",
        trackId,
        body: body.slice(0, SOURCE_READ_MAX_CHARS),
      }));
  const pickFile = deps.pickFile ?? pickTextFile;
  // A file or page pick in flight: a second click on Choose file or Use current page does nothing.
  let pickRunning = false;
  const { backFromTrack, openFromDetail, backToDetail } = trackScreenNav(
    state,
    draw,
  );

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
   * Add-source submit: reads the pasted text into a concept tree and shows the confirm screen. Nothing is
   * sent to the track here. A track with no goal has no route to send to: it is the empty-state decision,
   * so the screen shows its failed line and sends nothing. A failed read shows the confirm screen's failed line.
   */
  async function openSourceConfirm(
    text: string,
    sourceKind: PickedSource["sourceKind"] | "text" = "text",
    label?: string,
  ): Promise<void> {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "source-add") return;
    // A read already in flight: a second submit reads nothing.
    if (state.sourceAddStatus === "reading") return;
    const { trackId } = screen;
    if (state.trackGoalIds?.[trackId] === undefined) {
      state.sourceAddStatus = "failed";
      state.lastJob = { kind: "quiz-source", outcome: "failed" };
      draw();
      return;
    }
    state.sourceAddStatus = "reading";
    draw();
    let tree: ReturnType<typeof buildTree> = [];
    let failed = false;
    let reason: string | undefined;
    try {
      tree = buildTree(await readSource(trackId, text));
    } catch (err) {
      failed = true;
      reason = readFailureReason(err);
      state.lastJob = { kind: "quiz-source", outcome: "failed" };
    }
    // Left during the read: do not force the confirm screen over the one the user opened.
    if (state.trackScreen !== screen) return;
    state.sourceAddStatus = undefined;
    state.trackScreen = {
      kind: "source-confirm",
      trackId,
      text,
      tree,
      failed,
      sourceKind,
      label,
      reason,
    };
    draw();
  }

  /**
   * Runs one pick (file chooser or page read) from the add-source screen, then opens the confirm screen with
   * its text. A cancelled pick changes nothing. A rejected pick shows the failed line and sends nothing.
   */
  async function pickAndOpen(pick: () => Promise<PickedSource | null>): Promise<void> {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "source-add") return;
    if (pickRunning || state.sourceAddStatus === "reading") return;
    pickRunning = true;
    let picked: PickedSource | null;
    try {
      picked = await pick();
    } catch {
      pickRunning = false;
      // Left during the pick: do not show the failed line on the screen the user left.
      if (state.trackScreen === screen) {
        state.sourceAddStatus = "failed";
        draw();
      }
      return;
    }
    pickRunning = false;
    if (picked === null) return;
    // Left during the pick: do not force the confirm screen over the one the user opened.
    if (state.trackScreen !== screen) return;
    await openSourceConfirm(picked.text, picked.sourceKind, picked.label);
  }

  /** Choose file: the browser chooser picks one text file; its name labels the source. */
  function chooseFile(): Promise<void> {
    // The chooser opens from the click: no await runs before the pick starts.
    return pickAndOpen(async () => {
      const file = await pickFile();
      if (file === null) return null;
      return { text: file.text, sourceKind: "file", label: file.name };
    });
  }

  /**
   * Use current page: the page text comes from a background page read through panel:pagePick, not a core
   * route; its host and path label the source.
   */
  function usePage(): Promise<void> {
    return pickAndOpen(async () => {
      const page = await send<{ url: string; text: string }>({ type: "panel:pagePick" });
      if (page.text.trim() === "") throw new Error("page has no text");
      const url = new URL(page.url);
      return { text: page.text, sourceKind: "page", label: `${url.host}${url.pathname}` };
    });
  }

  /** Remove on the confirm screen: drops one area, topic or concept from the tree; sends nothing. */
  function removeFromConfirm(path: TrackTreePath): void {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "source-confirm") return;
    state.trackScreen = { ...screen, tree: removeNode(screen.tree, path) };
    draw();
  }

  /** Cancel on the confirm screen: back to the add-source screen with nothing sent. */
  function cancelConfirm(): void {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "source-confirm") return;
    state.trackScreen = { kind: "source-add", trackId: screen.trackId };
    draw();
  }

  /**
   * Add to track on the confirm screen: the only place that sends panel:addGoalSource, with the concept ids
   * left in the tree. The kind is the source's kind (text, file or page); the label is the first non-empty line
   * for pasted text, else the file name or page address, cut to the core NAME_LIMIT. A refused send keeps
   * the confirm screen open with the failed line; on success the sources reload and the detail is shown again.
   */
  async function addSourceFromConfirm(): Promise<void> {
    const screen = state.trackScreen;
    if (screen == null || screen.kind !== "source-confirm") return;
    // A send already in flight: a second click sends nothing, so a double click adds one source.
    if (state.sourceAddStatus === "reading") return;
    const { trackId, text } = screen;
    const goalId = state.trackGoalIds?.[trackId];
    const conceptIds = selectedConceptIds(screen.tree);
    if (goalId === undefined) return;
    const firstLine =
      text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
    const kind = screen.sourceKind ?? "text";
    // Pasted text is labelled by its first line; a file or page is labelled by its name or address.
    const rawLabel = kind === "text" ? firstLine : (screen.label ?? "");
    state.sourceAddStatus = "reading";
    // A new job replaces the last one's Done or Failed: the jobs line shows only the add in flight.
    state.lastJob = null;
    draw();
    try {
      await send({
        type: "panel:addGoalSource",
        trackId,
        goalId,
        input: {
          kind,
          // The core counts characters, not UTF-16 units: slicing by code point keeps a surrogate pair whole.
          label: Array.from(rawLabel).slice(0, SOURCE_LABEL_LIMIT).join(""),
          body: text,
          // An empty tree sends no concept_ids key: the core then routes the source without concepts.
          ...(conceptIds.length > 0 ? { concept_ids: [...conceptIds] } : {}),
        },
      });
    } catch {
      // The add failed whatever screen is open: the jobs line shows it on every tab.
      state.lastJob = { kind: "quiz-source", outcome: "failed" };
      // Only the screen that sent may show the failure: the user may have left it during the send.
      if (state.trackScreen === screen) {
        state.sourceAddStatus = undefined;
        state.trackScreen = { ...screen, failed: true };
        draw();
      }
      return;
    }
    // The add ended ok: the jobs line shows it as done on every tab, even when the user left the screen.
    state.lastJob = { kind: "quiz-source", outcome: "done" };
    // Left during the send: the close already cleared the status, and the sources reload on next open.
    if (state.trackScreen !== screen) return;
    // Status stays "reading" through the reload, so a second submit cannot add a duplicate source.
    await loadTrackSources(state, send, draw, trackId);
    // Left during the reload: do not force the detail screen over the one the user opened.
    if (state.trackScreen !== screen) return;
    backToDetail();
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
      // Use a course is not wired yet: it needs a course picker screen. Paste text reveals the box.
      onPasteText: () => {},
      onChooseFile: () => {
        void chooseFile();
      },
      onUsePage: () => {
        void usePage();
      },
      onUseCourse: () => {},
      onAddSource: (text) => {
        void openSourceConfirm(text);
      },
      onCancel: backToDetail,
    },
    sourceConfirm: {
      onRemove: removeFromConfirm,
      onAddToTrack: () => {
        void addSourceFromConfirm();
      },
      onCancel: cancelConfirm,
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
    onPatchTrack: (trackId, patch) =>
      send<Track>({ type: "panel:patchTrack", trackId, patch }),
    onDeleteTrack: (trackId) =>
      send<void>({ type: "panel:deleteTrack", trackId }),
    onAddDecisionPoint: (trackId, input) =>
      send<DecisionPoint>({ type: "panel:addDecisionPoint", trackId, input }),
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
