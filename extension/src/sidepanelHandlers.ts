/**
 * Side panel action handlers for the tabs and screens. Course handlers live in sidepanelCourse.ts,
 * review handlers in sidepanelReview.ts,
 * scan handlers in sidepanelScan.ts and sign-in in sidepanelSignIn.ts. Each handler sends one panel
 * message or changes the panel state, then redraws. bootPanel builds them once with its state, draw
 * helper and exam-mode wiring.
 */

import type { ModelhostRequest, ModelhostResult, PanelMessage, ReviewState } from "./messages";
import type { MatchQuestion, MergeReason, MiniQuestion } from "./coreClientTypes";
import type { PanelState } from "./sidepanelState";
import type { LocalModelHandlers } from "./sidepanelLocalModel";
import type { CloudKeyHandlers } from "./ui/panel/CloudKeyForm";
import type { PanelHandlers, PanelTab, SettingsPageHandlers } from "./types";
import type { ConceptAlias, ExamResult, IgnoredConcept, Joke, JokeSource, SummaryReply } from "./coreClientTypes";
import { OfflineQueue, type MarkOutcome, type QueuedMark } from "./offlineQueue";
import type { QueuedMarkView } from "./ui/panel/offlineQueue";
import type { ExamModeWiring } from "./sidepanelExamMode";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { TokenStore } from "./tokenStore";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { CoreClient, createStudyReport, getStudyProfile, type BearerSource } from "./coreClient";
export { panelSend } from "./panelSend";
import { REQUEST_TIMEOUT_MS } from "./config";
import { ignoredClientHandlers } from "./ui/panel/ignoredList";
import { userMessage } from "./ui/userMessage";
import { ignoredClient, openIgnoredPage, refreshIgnored } from "./sidepanelIgnored";
import { signInHandlers } from "./sidepanelSignIn";
import { trackHandlers } from "./sidepanelTracks";
import type { TrackTreeInput } from "./trackTree";
import { courseForConcepts, courseHandlers, loadPanelCourses, loadPanelLists } from "./sidepanelCourse";
import { reviewHandlers } from "./sidepanelReview";
import { listAllowedSources, removeAllowedSource, trustAllowedSource } from "./coreClientTracks";
import { scanHandlers } from "./sidepanelScan";
import { SettingsStore } from "./settingsStore";
import { focusEndsAt, isFocusOn } from "./ui/card/focus";
import { applyThenReload } from "./panelApply";
import { answerMatchQuestion, listConceptMerges, listMatchQuestions, undoMerge, type MatchAnswer } from "./coreClientMatch";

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
  cloudKey?: CloudKeyHandlers;
  settingsPages?: SettingsPageHandlers;
  /** Re-runs the server link probe at once (the connection detail's Retry now). */
  onRetry?: () => Promise<void>;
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
  state.allowlist = undefined;
  state.status = { kind: "idle" };
}

/** One queue row: a queued mark keeps no name, so its kind and id label it; it is not synced yet. */
function queuedMarkView(mark: QueuedMark): QueuedMarkView {
  return { label: `${mark.kind} ${mark.id}`, state: mark.state, time: "", synced: false };
}

/** The concept ids of the questions, each once: the scan tab lists the merges of these concepts. */
function questionConceptIds(questions: readonly MatchQuestion[]): number[] {
  return [...new Set(questions.map((question) => question.from_concept_id))];
}

/** The merges of each concept, one entry per merge id. A failed concept call is skipped; the other concepts still land. */
async function mergeReasonsOf(client: CoreClient, conceptIds: readonly number[]): Promise<MergeReason[]> {
  const replies = await Promise.allSettled(conceptIds.map((conceptId) => listConceptMerges(client, conceptId)));
  const byId = new Map<number, MergeReason>();
  for (const reply of replies) {
    if (reply.status !== "fulfilled") continue;
    for (const merge of reply.value) byId.set(merge.id, merge);
  }
  return [...byId.values()];
}

/** Builds every handler the side panel renders with; the closures share deps.state and redraw with deps.draw. */
export function buildPanelHandlers(deps: PanelHandlerDeps): PanelHandlers {
  const { api, state, tokens, bearer, draw, send, examMode, localModel, cloudKey, settingsPages, onRetry } = deps;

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

  /** Loads the study profile for the settings home's notifications switch, then redraws; a failed load leaves the switch off the home. */
  const loadStudyProfile = async (): Promise<void> => {
    const client = allowlistClient();
    if (client === null) return;
    try {
      state.studyProfile = await getStudyProfile(client);
    } catch {
      state.studyProfile = null;
    }
    draw();
  };

  /** Loads the open match questions and the merges of their concepts the scan tab shows, then redraws; a failed question load keeps the last lists. */
  const loadMatchQuestions = async (): Promise<void> => {
    const client = allowlistClient();
    if (client === null) return;
    try {
      const questions = await listMatchQuestions(client);
      state.matchQuestions = questions;
      state.mergeReasons = await mergeReasonsOf(client, questionConceptIds(questions));
    } catch {
      return;
    }
    draw();
  };

  /** Sends one match call over the open session's core, applies its local change, then reloads the open questions and their merges. A refused call shows its message on the status line and keeps the rows. A landed call that fails to reload keeps the local change and shows no error. */
  const matchCall = async (call: (client: CoreClient) => Promise<void>, onDone?: () => void): Promise<void> => {
    const client = allowlistClient();
    if (client === null) return;
    // The concepts of the questions before the call too: an accepted question leaves the list, its merge keeps its undo row.
    const conceptIds = questionConceptIds(state.matchQuestions ?? []);
    try {
      await call(client);
    } catch (err) {
      notice(userMessage(err));
      return;
    }
    onDone?.();
    try {
      const questions = await listMatchQuestions(client);
      state.matchQuestions = questions;
      state.mergeReasons = await mergeReasonsOf(client, [...new Set([...conceptIds, ...questionConceptIds(questions)])]);
    } catch {
      // The call landed: the local change stands until the next reload.
    }
    draw();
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
  const review = reviewHandlers({ api, state, draw });

  const handlers: PanelHandlers = {
    localModel,
    cloudKey,
    settingsPages,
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
    // The scan tab's match block: an answer or an undo over the open session's core; a refused call keeps the rows and shows its message.
    onMatchAnswer: (questionId: number, answer: MatchAnswer) =>
      matchCall(
        (client) => answerMatchQuestion(client, questionId, answer),
        // The answered question leaves the list at once, so a failed reload cannot leave it for a second answer.
        () => {
          state.matchQuestions = (state.matchQuestions ?? []).filter((question) => question.id !== questionId);
        },
      ),
    onUndoMerge: (mergeId: number) =>
      matchCall(
        (client) => undoMerge(client, mergeId),
        () => {
          state.mergeReasons = (state.mergeReasons ?? []).map((merge) => (merge.id === mergeId ? { ...merge, undone: true } : merge));
        },
      ),
    // The panel queues the scanned page's scan.graph job itself, over the open session's core.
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
        await reloadTracks();
        return;
      }
      if (tab === "settings") {
        // The home draws at once; the profile load redraws when it lands, so a slow core does not hold the tab.
        void loadStudyProfile();
      }
      if (tab === "scan") void loadMatchQuestions();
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

    async onOpenSettingsPage(page: SettingsPage) {
      if (page === "cloudKey") {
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
      if (page === "connection" || page === "sites" || page === "jokes" || page === "appearance") {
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
      // Keep this loading object: a reply counts only while it is still the open run (Stop or a second Quiz press replaces it).
      const loading = { status: "loading" as const, questions: [], index: 0 };
      state.reviewQuiz = loading;
      draw();
      let next: NonNullable<PanelState["reviewQuiz"]>;
      try {
        const questions = await send<MiniQuestion[]>({
          type: "panel:miniQuiz",
        });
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
      const reply = await api.runtime.sendMessage({
        type: "panel:setConcept",
        conceptId,
        state: conceptState,
      });
      if (!reply.ok) throw new Error(reply.error);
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
