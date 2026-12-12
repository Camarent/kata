/**
 * Side panel action handlers for the tabs and screens. Course handlers live in sidepanelCourse.ts,
 * scan handlers in sidepanelScan.ts and sign-in in sidepanelSignIn.ts. Each handler sends one panel
 * message or changes the panel state, then redraws. bootPanel builds them once with its state, draw
 * helper and exam-mode wiring.
 */

import type { ModelhostRequest, ModelhostResult, PanelMessage, ReviewRow, ReviewState } from "./messages";
import { DEFAULT_REVIEW_SORT, type MiniQuestion, type ReviewSortChoice } from "./coreClientTypes";
import type { PanelState } from "./sidepanelState";
import type { LocalModelHandlers } from "./sidepanelLocalModel";
import type { CloudKeyHandlers } from "./ui/panel/CloudKeyForm";
import type { PanelHandlers, PanelTab, SettingsPageHandlers } from "./types";
import type {
  ConceptAlias,
  DecisionPoint,
  ExamResult,
  GoalList,
  IgnoredConcept,
  Joke,
  JokeSource,
  SummaryReply,
  Track,
  TrackPage,
} from "./coreClientTypes";
import type { MarkOutcome } from "./offlineQueue";
import { showExamScreen, type ExamModeWiring } from "./sidepanelExamMode";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { TokenStore } from "./tokenStore";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { TrackSortKey } from "./ui/panel/tracksTab";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { CoreHttpError } from "./coreClient";
import { ignoredClientHandlers } from "./ui/panel/ignoredList";
import { userMessage } from "./ui/userMessage";
import { ignoredClient, openIgnoredPage, refreshIgnored } from "./sidepanelIgnored";
import { signInHandlers } from "./sidepanelSignIn";
import { loadTrackList, loadTrackSources, sortTrackRows, trackCreateHandlers, trackScreenNav } from "./sidepanelTracks";
import { courseForConcepts, courseHandlers, loadPanelCourses, loadPanelLists } from "./sidepanelCourse";
import { scanHandlers } from "./sidepanelScan";
import { SettingsStore } from "./settingsStore";
import { focusEndsAt, isFocusOn } from "./ui/card/focus";
import { MISSING_LIST_PREFIX } from "./ui/strings";

/** Everything the handlers read or change; bootPanel owns each of them. */
export interface PanelHandlerDeps {
  api: PanelChromeLike;
  state: PanelState;
  tokens: TokenStore;
  draw: () => void;
  send: <T>(message: PanelMessage) => Promise<T>;
  examMode: ExamModeWiring;
  localModel?: LocalModelHandlers;
  cloudKey?: CloudKeyHandlers;
  settingsPages?: SettingsPageHandlers;
  /** Re-runs the server link probe at once (the connection detail's Retry now). */
  onRetry?: () => Promise<void>;
}

/** Sends one panel message and returns its data; a core refusal keeps its status and code. */
export async function panelSend<T>(api: Pick<PanelChromeLike, "runtime">, message: PanelMessage): Promise<T> {
  const reply = await api.runtime.sendMessage(message);
  if (!reply.ok) {
    if (reply.status !== undefined) throw new CoreHttpError(reply.status, reply.code);
    throw new Error(reply.error);
  }
  return reply.data as T;
}

/** Drops the panel's view of the session: first-run form, no rows, no courses. */
export function clearPanelSession(state: PanelState): void {
  state.session = null;
  state.changing = false;
  state.pendingUrl = undefined;
  state.rows = [];
  state.scan = undefined;
  // Marks made in the dropped session must not show on the next user's scan of the same blocks.
  state.knownBlocks = new Set();
  state.review = null;
  state.courses = [];
  state.coursesFailed = false;
  state.coursePage = null;
  state.coursePreview = null;
  state.courseRegenerate = null;
  state.courseGenerate = false;
  state.lists = undefined;
  state.listScreen = null;
  state.listCreate = null;
  state.tracks = undefined;
  state.trackViews = undefined;
  state.trackGoalIds = undefined;
  state.trackSourcesError = undefined;
  state.trackCreated = undefined;
  state.settingsPage = null;
  state.tab = "scan";
  state.status = { kind: "idle" };
}

/** Builds every handler the side panel renders with; the closures share deps.state and redraw with deps.draw. */
export function buildPanelHandlers(deps: PanelHandlerDeps): PanelHandlers {
  const { api, state, tokens, draw, send, examMode, localModel, cloudKey, settingsPages, onRetry } = deps;

  /** Shows a sign-in or server message on the status line. */
  const notice = (text: string): void => {
    state.status = { kind: "notice", text };
    draw();
  };

  /** Courses and the Lists section load together; lists load even when the courses call throws. */
  const loadCourses = async (): Promise<void> => {
    try {
      await loadPanelCourses(api, state);
    } finally {
      await loadPanelLists(api, state);
    }
  };

  /** Tracks for the Tracks tab from the panel:tracks reply; a refused list shows the could-not-load state. */
  const loadTracks = (): Promise<void> => loadTrackList(state, send, draw);

  /** Loads the review rows for a sort choice; true when the panel:review reply was ok. */
  const fetchReview = async (choice: ReviewSortChoice): Promise<boolean> => {
    const reply = await api.runtime.sendMessage({ type: "panel:review", choice });
    if (!reply.ok) {
      state.status = { kind: "error", reason: "failed" };
      return false;
    }
    state.review = reply.data as ReviewRow[];
    state.tab = "review";
    return true;
  };

  const { backFromTrack, openFromDetail, backToDetail } = trackScreenNav(state, draw);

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
      await handlers.onCreateGoalList?.(trackId, goalId, { name: `${MISSING_LIST_PREFIX}${view.name}` });
    } catch (err) {
      notice(userMessage(err));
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

  /** Back from the ignored list page to the settings home. */
  const backToSettings = (): void => {
    state.settingsPage = null;
    draw();
  };

  /** Back from an exam screen to the settings home. */
  const closeExam = (): void => {
    state.examScreen = null;
    draw();
  };

  const courses = courseHandlers({ api, state, draw });

  const handlers: PanelHandlers = {
    localModel,
    cloudKey,
    settingsPages,
    ...(onRetry === undefined ? {} : { onRetry }),
    ...examMode.handlers,
    ...signInHandlers({
      api,
      state,
      tokens,
      notice,
      draw,
      clearSession: () => clearPanelSession(state),
      loadCourses,
    }),
    onChangeServer() {
      state.changing = true;
      state.status = { kind: "idle" };
      draw();
    },

    onCancelChange() {
      state.changing = false;
      // A cancelled change drops the URL the owner typed: the next Change server prefills the session's.
      state.pendingUrl = undefined;
      state.status = { kind: "idle" };
      draw();
    },

    ...scanHandlers({ api, state, draw }),

    async onKnown(topicId: number, blockId?: string): Promise<MarkOutcome> {
      const reply = await api.runtime.sendMessage({ type: "panel:known", topicId });
      if (!reply.ok) throw new Error(reply.error);
      // Remember the marked block: a re-scan of the same page reports it new again, the mark stays.
      if (blockId !== undefined) state.knownBlocks = new Set(state.knownBlocks).add(blockId);
      return reply.data as MarkOutcome;
    },

    async onFocusToggle() {
      const endsAt = isFocusOn(state.focusEnds ?? null, Date.now) ? null : focusEndsAt(Date.now);
      state.focusEnds = endsAt;
      draw();
      await new SettingsStore(api.storage.local).setFocusEnds(endsAt);
    },

    async onTab(tab: PanelTab) {
      if (tab === "review") {
        await handlers.onReview();
        return;
      }
      state.review = null;
      state.reviewQuiz = null;
      state.tab = tab;
      state.settingsPage = null;
      state.examScreen = null;
      if (tab === "tracks") {
        await loadTracks();
        // The list reload rebuilds each track's view without sources; an open detail reloads its own.
        const screen = state.trackScreen;
        if (screen?.kind === "detail") await loadTrackSources(state, send, draw, screen.trackId);
        return;
      }
      draw();
    },

    onSortTracks(sort: TrackSortKey, order: SortOrder) {
      if (state.tracks === undefined) return;
      state.tracks = { ...state.tracks, sort, order, rows: sortTrackRows(state.tracks.rows, sort, order) };
      draw();
    },

    onSortCourses(sort: SortKey, order: SortOrder) {
      state.coursesSort = sort;
      state.coursesOrder = order;
      draw();
    },

    async onOpenSettingsPage(page: SettingsPage) {
      if (page === "cloudKey") {
        await cloudKey?.onOpen();
        return;
      }
      if (page === "ignored") {
        await openIgnoredPage(state, send, draw);
        return;
      }
      // Models and Allowed sources read no settings store, so the panel opens them directly.
      if (page === "models" || page === "allowlist") {
        state.settingsPage = page;
        draw();
        return;
      }
      if (page === "connection" || page === "sites" || page === "jokes" || page === "appearance") {
        await settingsPages?.open(page);
      }
    },

    onOpenExamEntry: openExamEntry,

    examEntry: {
      async onSave(input) {
        // The score field is a percentage from 0 to 100 ("85"); the core takes a fraction from 0 to 1.
        // A blank score is refused: Number("") is 0, which would store a 0% result.
        const trimmed = input.score.trim();
        const percent = trimmed === "" ? Number.NaN : Number(trimmed);
        if (!Number.isFinite(percent) || percent < 0 || percent > 100 || input.date === "") {
          throw new Error("invalid exam result");
        }
        const payload = JSON.stringify({
          origin: "page",
          taken_at: `${input.date}T00:00:00Z`,
          passed: input.passed,
          score: percent / 100,
          concepts: [],
        });
        const result = await send<ExamResult>({ type: "panel:importExamResult", payload });
        state.examScreen = { kind: "result", result };
        draw();
      },
      onCancel: closeExam,
    },

    examResult: {
      // Back leaves the result without marking anything; the settings home shows again.
      onBack: closeExam,
      // Opens the first listed course that covers a wrong concept, through the Courses tab's open path.
      // On success the Courses tab shows the course page; a refused open keeps the result with its message.
      onOpenItems(conceptIds) {
        const course = courseForConcepts(state.courses, conceptIds);
        if (course === undefined) return;
        const shown = state.examScreen?.kind === "result" ? state.examScreen : null;
        // The result is only touched while it is still the one on screen.
        const stillShown = (): boolean =>
          shown !== null && state.examScreen?.kind === "result" && state.examScreen.result === shown.result;
        courses.onOpenCourse(course.id).then(
          () => {
            if (!stillShown()) return;
            state.tab = "courses";
            state.examScreen = null;
            state.courseGenerate = false;
            state.listScreen = null;
            state.settingsPage = null;
            draw();
          },
          (err: unknown) => {
            if (shown === null || !stillShown()) return;
            state.examScreen = { ...shown, openError: userMessage(err) };
            draw();
          },
        );
      },
      onConfirm(conceptIds) {
        const shown = state.examScreen;
        if (shown?.kind !== "result") return;
        // A refused confirm keeps the result screen with an error line; Done can be pressed again.
        void send<ExamResult>({ type: "panel:confirmExamResult", resultId: shown.result.id, conceptIds }).then(
          closeExam,
          () => {
            state.examScreen = { kind: "result", result: shown.result, confirmFailed: true };
            draw();
          },
        );
      },
    },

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

    async onReview() {
      await fetchReview(state.reviewSort ?? DEFAULT_REVIEW_SORT);
      draw();
    },

    /** The sort choice is kept only when the reload succeeds; a failed reply keeps the previous sort. */
    async onReviewSort(choice: ReviewSortChoice) {
      if (await fetchReview(choice)) state.reviewSort = choice;
      draw();
    },

    // Quiz me on the Review tab loads the mini quiz and opens its run on the Review tab; no open track is needed.
    async onReviewQuiz() {
      // Keep this loading object: a reply counts only while it is still the open run (Stop or a second Quiz press replaces it).
      const loading = { status: "loading" as const, questions: [], index: 0 };
      state.reviewQuiz = loading;
      draw();
      let next: NonNullable<PanelState["reviewQuiz"]>;
      try {
        const questions = await send<MiniQuestion[]>({ type: "panel:miniQuiz" });
        next =
          questions.length === 0
            ? { status: "empty", questions: [], index: 0 }
            : { status: "ready", questions, index: 0 };
      } catch {
        next = { status: "error", questions: [], index: 0 };
      }
      if (state.reviewQuiz !== loading) return;
      state.reviewQuiz = next;
      draw();
    },

    async onSetConcept(conceptId: number, conceptState: ReviewState) {
      const reply = await api.runtime.sendMessage({ type: "panel:setConcept", conceptId, state: conceptState });
      if (!reply.ok) throw new Error(reply.error);
    },

    onCloseReview() {
      state.review = null;
      state.tab = "scan";
      draw();
    },

    ...courses,

    async onModelhost(request: ModelhostRequest) {
      const reply = await api.runtime.sendMessage({ type: "panel:modelhost", request });
      if (!reply.ok) throw new Error(reply.error);
      return reply.data as ModelhostResult;
    },

    onLoadTracks: (opts) => send<TrackPage>({ type: "panel:tracks", limit: opts?.limit, beforeId: opts?.beforeId }),
    onGetTrack: (trackId) => send<Track>({ type: "panel:getTrack", trackId }),
    onCreateTrack: (input) => send<Track>({ type: "panel:createTrack", input }),
    onCreateGoalList: (trackId, goalId, input) => send<GoalList>({ type: "panel:createGoalList", trackId, goalId, input }),
    onPatchTrack: (trackId, patch) => send<Track>({ type: "panel:patchTrack", trackId, patch }),
    onDeleteTrack: (trackId) => send<void>({ type: "panel:deleteTrack", trackId }),
    onAddDecisionPoint: (trackId, input) => send<DecisionPoint>({ type: "panel:addDecisionPoint", trackId, input }),
    onAddQuizSource: (url) => send<number>({ type: "panel:addQuizSource", url }),
    onImportExamResult: (payload) => send<ExamResult>({ type: "panel:importExamResult", payload }),
    onConfirmExamResult: (resultId, conceptIds) =>
      send<ExamResult>({ type: "panel:confirmExamResult", resultId, conceptIds }),
    onDismissExamResult: (resultId) => send<ExamResult>({ type: "panel:dismissExamResult", resultId }),
    onLoadIgnored: () => send<IgnoredConcept[]>({ type: "panel:ignored" }),
    onIgnoreConcept: (conceptId) => send<void>({ type: "panel:ignoreConcept", conceptId }),
    onUnignoreConcept: (conceptId) => send<void>({ type: "panel:unignoreConcept", conceptId }),
    ignoredList: ignoredClientHandlers(
      ignoredClient(send),
      () => refreshIgnored(state, send, draw),
      backToSettings,
    ),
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
        courses.onOpenGenerate?.();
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
    trackCreate: trackCreateHandlers({ state, send, loadTracks, onCancel: backFromTrack }),
    onListConceptAliases: (conceptId) => send<ConceptAlias[]>({ type: "panel:listConceptAliases", conceptId }),
    onAddConceptAlias: (conceptId, alias) => send<ConceptAlias>({ type: "panel:addConceptAlias", conceptId, alias }),
    onMarkConceptViewed: (conceptId) => send<void>({ type: "panel:markConceptViewed", conceptId }),
    onRequestSummary: (url, text) => send<SummaryReply>({ type: "panel:requestSummary", url, text }),
    onCachedSummary: (url, textSha256) => send<string | null>({ type: "panel:cachedSummary", url, textSha256 }),
    onNextJoke: () => send<Joke | null>({ type: "panel:nextJoke" }),
    onListJokeSources: () => send<JokeSource[]>({ type: "panel:listJokeSources" }),
  };
  return handlers;
}
