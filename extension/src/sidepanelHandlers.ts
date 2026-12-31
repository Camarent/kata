/**
 * Side panel action handlers for the tabs and screens. Course handlers live in sidepanelCourse.ts,
 * review handlers in sidepanelReview.ts,
 * scan handlers in sidepanelScan.ts and sign-in in sidepanelSignIn.ts. Each handler sends one panel
 * message or changes the panel state, then redraws. bootPanel builds them once with its state, draw
 * helper and exam-mode wiring.
 */

import type { ModelhostRequest, ModelhostResult, PanelMessage, RuntimeLike, ReviewState } from "./messages";
import { openListPicker } from "./overlayBlockMenu";
import { isScanPageInfo } from "./sidepanelRows";
import type { PanelState, QuizSourceAddState, QuizSourceNotice } from "./sidepanelState";
import { CoreHttpError } from "./coreClientErrors";
import { loadMiniQuiz, recordConceptState } from "./sidepanelMiniQuiz";
import type { LocalModelHandlers } from "./sidepanelLocalModel";
import type { CloudSetupsPanelHandlers } from "./sidepanelCloudSetups";
import type { PanelHandlers, PanelTab, QuizSourceAddHandlers, SettingsPageHandlers } from "./types";
import type { ConceptAlias, ExamResult, IgnoredConcept, Joke, JokeSource, SummaryReply } from "./coreClientTypes";
import { OfflineQueue, type MarkOutcome, type QueuedMark } from "./offlineQueue";
import type { QueuedMarkView } from "./ui/panel/offlineQueue";
import type { ExamModeWiring } from "./sidepanelExamMode";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { TokenStore } from "./tokenStore";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { CoreClient, createStudyReport, type BearerSource, type GraphConceptOut } from "./coreClient";
export { panelSend } from "./panelSend";
import { REQUEST_TIMEOUT_MS } from "./config";
import { dailyApi } from "./cardRequests";
import { ignoredClientHandlers } from "./ui/panel/ignoredList";
import { studyMessage, userMessage } from "./ui/userMessage";
import { ignoredClient, openIgnoredPage, refreshIgnored } from "./sidepanelIgnored";
import { signInHandlers } from "./sidepanelSignIn";
import { trackHandlers } from "./sidepanelTracks";
import type { TrackTreeInput } from "./trackTree";
import { courseForConcepts, courseHandlers, loadPanelCourses, loadPanelLists } from "./sidepanelCourse";
import { reviewHandlers } from "./sidepanelReview";
import { listAllowedSources, removeAllowedSource, trustAllowedSource } from "./coreClientTracks";
import { clearScanReadState, scanHandlers } from "./sidepanelScan";
import { SettingsStore } from "./settingsStore";
import { focusEndsAt, isFocusOn } from "./ui/card/focus";
import { applyThenReload } from "./panelApply";
import { buildMatchHandlers } from "./sidepanelMatch";

/** HTTP 400 from the core on add: the host is pending trust. */
const HTTP_BAD_REQUEST = 400;

/** The core's `detail.code` on the one 400 that means the host is pending (core quiz.py request_source); other 400s are failures. */
const SOURCE_PENDING_CODE = "source_pending";

/** Everything the handlers read or change; bootPanel owns each of them. */
export interface PanelHandlerDeps {
  api: PanelChromeLike;
  state: PanelState;
  tokens: TokenStore;
  /** Bearer of the signed-in OIDC session for the panel's direct core calls (the match and allowlist routes need it); unset sends no bearer. */
  bearer?: BearerSource;
  draw: () => void;
  send: <T>(message: PanelMessage) => Promise<T>;
  examMode: ExamModeWiring;
  localModel?: LocalModelHandlers;
  cloudKey?: CloudSetupsPanelHandlers;
  settingsPages?: SettingsPageHandlers;
  /** Re-runs the server link probe at once (the connection detail's Retry now). */
  onRetry?: () => Promise<void>;
  /** Starts the Courses list poll after a course create or regenerate; unset means no poll. */
  startCoursePoll?: () => void;
  /** Reads a pasted source into track tree rows for one track; unset means the production reader (panel:readTrackSource). */
  readSource?: (trackId: number, body: string) => Promise<readonly TrackTreeInput[]>;
}

/** Drops the panel's view of the session: first-run form, no courses. */
export function clearPanelSession(state: PanelState): void {
  state.session = null;
  state.changing = false;
  state.pendingUrl = undefined;
  // The link state belongs to the dropped server: a stale serverUp would draw Connected for the next one.
  state.link = undefined;
  state.scan = undefined;
  clearScanReadState(state);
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
  // Pasted source text and the open track screen belong to the dropped account: they must not survive into the next one.
  state.sourceAddDraft = undefined;
  state.sourceAddStatus = undefined;
  state.trackScreen = null;
  state.settingsPage = null;
  state.tab = "scan";
  state.allowlist = undefined;
  state.status = { kind: "idle" };
}

/** One queue row: a queued mark keeps no name, so its kind and id label it; it is not synced yet. */
function queuedMarkView(mark: QueuedMark): QueuedMarkView {
  return { label: `${mark.kind} ${mark.id}`, state: mark.state, time: "", synced: false };
}

/**
 * Today tab read: the daily item count through the daily API, plus the tracks so the no-goals rule fires
 * on a fresh open, before Goals ever opened in the session. Exam mode on, or its read failed, sends no daily read;
 * a failed daily read keeps its error text for the tab.
 */
async function loadToday(api: PanelChromeLike, state: PanelState, loadTracks: () => Promise<void>): Promise<void> {
  if (state.examMode === true || state.examReadFailed === true) {
    state.today = {};
    return;
  }
  // Unset while the reads run, so the tab claims nothing from an earlier or skipped read.
  state.today = undefined;
  await loadTracks();
  try {
    const daily = await dailyApi(api.runtime).getStudyDaily();
    state.today = { dailyDue: daily.items.length };
  } catch (err) {
    state.today = { dailyError: studyMessage(err) };
  }
}

/**
 * The runtime the list picker sends through: the panel's sendMessage, and a successful panel:addToList reports its
 * list name to onAdded. The picker reads no messages, so its listener is a no-op.
 */
function pickListRuntime(api: PanelChromeLike, onAdded: (listName: string) => void): RuntimeLike {
  return {
    onMessage: { addListener: () => undefined },
    sendMessage: async (message: PanelMessage) => {
      const reply = await api.runtime.sendMessage(message);
      if (message.type === "panel:addToList" && reply.ok) onAdded(message.listName);
      return reply;
    },
  };
}

/** The open page's URL from the background's scan page read; null when the read fails or names no page. */
async function openPageUrl(api: PanelChromeLike): Promise<string | null> {
  try {
    const reply = await api.runtime.sendMessage({ type: "panel:scanPage" });
    return reply.ok && isScanPageInfo(reply.data) ? reply.data.url : null;
  } catch {
    return null;
  }
}

/** Builds every handler the side panel renders with; the closures share deps.state and redraw with deps.draw. */
export function buildPanelHandlers(deps: PanelHandlerDeps): PanelHandlers {
  const { api, state, tokens, bearer, draw, send, examMode, localModel, cloudKey, settingsPages, onRetry, startCoursePoll } = deps;

  // Counts every tab change, before any await: a quiz started before a change compares the count and stays off the new tab.
  let tabChanges = 0;

  /** Shows a sign-in or server message on the status line. */
  const notice = (text: string): void => {
    state.status = { kind: "notice", text };
    draw();
  };

  /** Courses and the Lists section load together; lists load even when the courses call throws. */
  const loadCourses = async (): Promise<void> => {
    try {
      await loadPanelCourses(api, state);
      startCoursePoll?.();
    } finally {
      await loadPanelLists(api, state);
    }
  };

  const { reloadTracks, ...trackScreens } = trackHandlers({
    state,
    send,
    draw,
    openCourseGenerate: () => courses.onOpenGenerate?.(),
    readSource: deps.readSource,
  });

  /** A client for the open session, or null when signed out. Carries the session bearer: the authed routes (match, allowlist) answer 401 without it. */
  const allowlistClient = (): CoreClient | null => {
    const session = state.session;
    if (session === null) return null;
    // Wrapped: the transport calls fetchImpl as a method, and a bare window fetch throws "Illegal invocation" then.
    return new CoreClient({ baseUrl: session.baseUrl, auth: bearer, timeoutMs: REQUEST_TIMEOUT_MS, fetchImpl: (input, init) => fetch(input, init) });
  };

  /** Loads the allowed sources into the state and redraws. A failed list keeps the last one and shows the failed status. */
  const loadAllowlist = async (): Promise<void> => {
    const client = allowlistClient();
    if (client === null) {
      state.status = { kind: "error", reason: "failed" };
      draw();
      return;
    }
    try {
      state.allowlist = await listAllowedSources(client);
    } catch {
      state.status = { kind: "error", reason: "failed" };
    }
    draw();
  };

  /** Sends one trust or remove call, then reloads the list. A failed call keeps the last list and shows the failed status. */
  const changeAllowedSource = async (
    change: (client: CoreClient, sourceId: number) => Promise<void>,
    sourceId: number,
  ): Promise<void> => {
    const client = allowlistClient();
    if (client === null) {
      state.status = { kind: "error", reason: "failed" };
      draw();
      return;
    }
    try {
      await change(client, sourceId);
    } catch {
      state.status = { kind: "error", reason: "failed" };
      draw();
      return;
    }
    await loadAllowlist();
  };

  /** The add form's state, created on first use. */
  const quizSourceAdd = (): QuizSourceAddState => {
    state.quizSourceAdd ??= { address: "", busy: false, notice: null };
    return state.quizSourceAdd;
  };

  /** Add-a-source form handlers. A 400 with the pending detail code means the host is pending: the list reloads and the address stays in the field. */
  const quizSourceAddHandlers: QuizSourceAddHandlers = {
    setAddress(address: string) {
      quizSourceAdd().address = address;
    },
    refuse() {
      quizSourceAdd().notice = { kind: "refused" };
      draw();
    },
    async add(url: string): Promise<void> {
      const form = quizSourceAdd();
      if (form.busy) return;
      form.busy = true;
      form.notice = null;
      draw();
      let pending = false;
      let notice: QuizSourceNotice;
      try {
        await send<number>({ type: "panel:addQuizSource", url });
        form.address = "";
        notice = { kind: "accepted" };
      } catch (err) {
        pending = err instanceof CoreHttpError && err.status === HTTP_BAD_REQUEST && err.code === SOURCE_PENDING_CODE;
        notice = pending ? { kind: "pending" } : { kind: "failed", text: studyMessage(err) };
      }
      form.notice = notice;
      form.busy = false;
      if (pending) await loadAllowlist();
      else draw();
    },
  };

  const matchHandlers = buildMatchHandlers({ state, draw, notice, client: allowlistClient, area: (api.storage as PanelChromeLike["storage"] | undefined)?.local, userMessage });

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

  const courses = courseHandlers({ api, state, draw, startCoursePoll });
  const review = reviewHandlers({ api, state, draw });

  const handlers: PanelHandlers = {
    localModel,
    cloudKey,
    settingsPages,
    dailyApi: dailyApi(api.runtime),
    async onStartDaily() {
      state.todaySession = true;
      draw();
    },
    async onEndDaily() {
      // Back ends the session and reads the count again, so the suggestion shows the current number.
      state.todaySession = false;
      await loadToday(api, state, reloadTracks);
      draw();
    },
    ...(bearer === undefined ? {} : { bearer }),
    ...(onRetry === undefined ? {} : { onRetry }),
    ...examMode.handlers,
    onOpenExamImport: examMode.openImport,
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

    // The Report wrong control of the graph view: the study report create method over the open session's core.
    onReportWrong: async (input) => {
      const client = allowlistClient();
      if (client === null) throw new Error("not signed in");
      return createStudyReport(client, input);
    },
    // The scan tab's match block: the undo handler from sidepanelMatch.
    onUndoMerge: matchHandlers.onUndoMerge,
    // The panel opens with the scan tab's merge rows: the same load the Scan tab runs, signed out does nothing.
    loadMatchQuestions: matchHandlers.loadMatchQuestions,
    // The panel reloads the stored page rows after each done chunk of a scan, over the open session's core.
    ...scanHandlers({
      api,
      area: (api.storage as PanelChromeLike["storage"] | undefined)?.local,
      state,
      draw,
      graph: { client: allowlistClient },
    }),

    async onKnown(topicId: number): Promise<MarkOutcome> {
      const reply = await api.runtime.sendMessage({
        type: "panel:known",
        topicId,
      });
      if (!reply.ok) throw new Error(reply.error);
      return reply.data as MarkOutcome;
    },

    async onFocusToggle() {
      const endsAt = isFocusOn(state.focusEnds ?? null, Date.now) ? null : focusEndsAt(Date.now);
      state.focusEnds = endsAt;
      draw();
      await new SettingsStore(api.storage.local).setFocusEnds(endsAt);
    },

    async onTab(tab: PanelTab) {
      tabChanges += 1;
      // A daily session belongs to the Today tab: any tab change ends it.
      state.todaySession = false;
      // A track quiz run keeps no state once the tab changes (reviewQuiz is cleared below): its screen goes back to the track detail, so returning to Tracks never shows the loading line.
      if (state.trackScreen?.kind === "quiz") {
        state.trackScreen = { kind: "detail", trackId: state.trackScreen.trackId };
      }
      state.reviewQuiz = null;
      if (tab === "review") {
        await handlers.onReview();
        // The Library lists come from the core: a page change may have moved them, so they reload here.
        await loadPanelLists(api, state);
        draw();
        return;
      }
      state.review = null;
      state.tab = tab;
      state.settingsPage = null;
      state.examScreen = null;
      if (tab === "today") {
        await loadToday(api, state, reloadTracks);
        draw();
        return;
      }
      if (tab === "tracks") {
        // Goals shows the courses too: the counts come from the core, so the courses and lists reload, and the course poll starts.
        await loadPanelCourses(api, state);
        startCoursePoll?.();
        await loadPanelLists(api, state);
        await reloadTracks();
        return;
      }
      if (tab === "scan") void matchHandlers.loadMatchQuestions();
      draw();
    },

    /** Loads the unsynced marks and opens the Not synced marks screen. */
    async onShowQueue() {
      const session = state.session;
      if (session === null) return;
      const client = new CoreClient({ baseUrl: session.baseUrl, auth: bearer, timeoutMs: REQUEST_TIMEOUT_MS, fetchImpl: (input, init) => fetch(input, init) });
      const marks = await new OfflineQueue(api.storage.local, client).pending();
      state.queue = marks.map(queuedMarkView);
      draw();
    },

    onCloseQueue() {
      state.queue = null;
      draw();
    },

    quizSourceAdd: quizSourceAddHandlers,

    onTrustSource(sourceId: number) {
      return changeAllowedSource(trustAllowedSource, sourceId);
    },

    onRemoveSource(sourceId: number) {
      return changeAllowedSource(removeAllowedSource, sourceId);
    },

    onSortCourses(sort: SortKey, order: SortOrder) {
      // No reload: the apply and draw run synchronously before the helper returns.
      void applyThenReload(draw, () => {
        state.coursesSort = sort;
        state.coursesOrder = order;
      });
    },

    onGraphSort(sort: SortKey, order: SortOrder) {
      state.graphSort = sort;
      state.graphSortOrder = order;
      draw();
    },

    onGraphConcept(conceptId: number): Promise<GraphConceptOut> {
      return deps.send<GraphConceptOut>({ type: "panel:graphConcept", conceptId });
    },

    async onOpenSettingsPage(page: SettingsPage) {
      // The Open Settings button sits on the Scan tab: the Settings tab must show, or the page stays hidden.
      state.tab = "settings";
      if (page === "cloudKey") {
        state.settingsPage = page;
        draw();
        await cloudKey?.onOpen();
        return;
      }
      if (page === "ignored") {
        await openIgnoredPage(state, send, draw);
        return;
      }
      // Models, Allowed sources and Transcripts read no settings store, so the panel opens them directly.
      if (page === "models" || page === "allowlist" || page === "transcripts") {
        state.settingsPage = page;
        draw();
        if (page === "allowlist") await loadAllowlist();
        return;
      }
      if (page === "connection" || page === "sites" || page === "jokes" || page === "appearance" || page === "usage") {
        await settingsPages?.open(page);
      }
    },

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
        const result = await send<ExamResult>({
          type: "panel:importExamResult",
          payload,
        });
        state.examScreen = { kind: "result", result };
        draw();
      },
      onCancel: closeExam,
    },

    examResult: {
      // Back leaves the result without marking anything; the settings home shows again.
      onBack: closeExam,
      // Opens the first listed course that covers a wrong concept, through the Goals tab's open path.
      // On success the Goals tab shows the course page; a refused open keeps the result with its message.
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
            state.tab = "tracks";
            state.trackScreen = null;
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
        void send<ExamResult>({
          type: "panel:confirmExamResult",
          resultId: shown.result.id,
          conceptIds,
        }).then(closeExam, () => {
          state.examScreen = {
            kind: "result",
            result: shown.result,
            confirmFailed: true,
          };
          draw();
        });
      },
    },

    ...review,

    // Quiz me on the Review tab loads the mini quiz and opens its run on the Review tab; no open track is needed.
    async onReviewQuiz() {
      await loadMiniQuiz(state, send, draw);
    },

    // Quiz me on This page loads the mini quiz for the open page and draws its run there; Retry keeps the page scope.
    async onScanQuiz() {
      const changesBefore = tabChanges;
      const pageUrl = await openPageUrl(api);
      // The tab changed while the page was read (even one still loading its reply): the quiz belongs to the old tab, so no run starts.
      if (tabChanges !== changesBefore) return;
      if (pageUrl === null) {
        // No open page to scope the quiz: the error banner shows while any open reviewQuiz run is not cleared, so Retry cannot open a scopeless quiz over the rows.
        state.status = { kind: "error", reason: "failed" };
        draw();
        return;
      }
      await loadMiniQuiz(state, send, draw, { kind: "page", pageUrl });
    },

    // Add to list rows and Learn the N new: the list picker sends panel:addToList through the panel's runtime.
    pickList: (body, conceptIds, close, onAdded) =>
      openListPicker(body.ownerDocument, pickListRuntime(api, onAdded), body, conceptIds, close),

    async onSetConcept(conceptId: number, conceptState: ReviewState) {
      const reply = await api.runtime.sendMessage({
        type: "panel:setConcept",
        conceptId,
        state: conceptState,
      });
      if (!reply.ok) throw new Error(reply.error);
      recordConceptState(state, conceptId, conceptState);
      draw();
    },

    onCloseReview() {
      state.review = null;
      state.tab = "scan";
      draw();
    },

    ...courses,

    async onModelhost(request: ModelhostRequest) {
      const reply = await api.runtime.sendMessage({
        type: "panel:modelhost",
        request,
      });
      if (!reply.ok) throw new Error(reply.error);
      return reply.data as ModelhostResult;
    },

    onAddQuizSource: (url) => send<number>({ type: "panel:addQuizSource", url }),
    onImportExamResult: (payload) => send<ExamResult>({ type: "panel:importExamResult", payload }),
    onConfirmExamResult: (resultId, conceptIds) =>
      send<ExamResult>({
        type: "panel:confirmExamResult",
        resultId,
        conceptIds,
      }),
    onDismissExamResult: (resultId) => send<ExamResult>({ type: "panel:dismissExamResult", resultId }),
    onLoadIgnored: () => send<IgnoredConcept[]>({ type: "panel:ignored" }),
    onIgnoreConcept: (conceptId) => send<void>({ type: "panel:ignoreConcept", conceptId }),
    onUnignoreConcept: (conceptId) => send<void>({ type: "panel:unignoreConcept", conceptId }),
    ignoredList: ignoredClientHandlers(ignoredClient(send), () => refreshIgnored(state, send, draw), backToSettings),
    ...trackScreens,
    onListConceptAliases: (conceptId) => send<ConceptAlias[]>({ type: "panel:listConceptAliases", conceptId }),
    onAddConceptAlias: (conceptId, alias) => send<ConceptAlias>({ type: "panel:addConceptAlias", conceptId, alias }),
    onUndoConceptMerge: (mergeId) => send<void>({ type: "panel:undoConceptMerge", mergeId }),
    onMarkConceptViewed: (conceptId) => send<void>({ type: "panel:markConceptViewed", conceptId }),
    onRequestSummary: (url, text) => send<SummaryReply>({ type: "panel:requestSummary", url, text }),
    onCachedSummary: (url, textSha256) => send<string | null>({ type: "panel:cachedSummary", url, textSha256 }),
    onNextJoke: () => send<Joke | null>({ type: "panel:nextJoke" }),
    onListJokeSources: () => send<JokeSource[]>({ type: "panel:listJokeSources" }),
  };
  return handlers;
}
