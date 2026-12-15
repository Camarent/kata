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
import type { ConceptAlias, ExamResult, IgnoredConcept, Joke, JokeSource, SummaryReply } from "./coreClientTypes";
import { OfflineQueue, type MarkOutcome, type QueuedMark } from "./offlineQueue";
import type { QueuedMarkView } from "./ui/panel/offlineQueue";
import type { ExamModeWiring } from "./sidepanelExamMode";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { TokenStore } from "./tokenStore";
import type { SettingsPage } from "./ui/panel/settingsHome";
import type { SortKey, SortOrder } from "./ui/sortControl";
import { CoreClient, CoreHttpError } from "./coreClient";
import { REQUEST_TIMEOUT_MS } from "./config";
import { ignoredClientHandlers } from "./ui/panel/ignoredList";
import { userMessage } from "./ui/userMessage";
import { ignoredClient, openIgnoredPage, refreshIgnored } from "./sidepanelIgnored";
import { signInHandlers } from "./sidepanelSignIn";
import { trackHandlers } from "./sidepanelTracks";
import type { TrackTreeInput } from "./trackTree";
import { courseForConcepts, courseHandlers, loadPanelCourses, loadPanelLists } from "./sidepanelCourse";
import { listAllowedSources, removeAllowedSource, trustAllowedSource } from "./coreClientTracks";
import { scanHandlers } from "./sidepanelScan";
import { SettingsStore } from "./settingsStore";
import { focusEndsAt, isFocusOn } from "./ui/card/focus";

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
  /** Reads a pasted source into track tree rows; unset means no source read route (an empty tree). */
  readSource?: (text: string) => Promise<readonly TrackTreeInput[]>;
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
  // The link state belongs to the dropped server: a stale serverUp would draw Connected for the next one.
  state.link = undefined;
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
  state.allowlist = undefined;
  state.status = { kind: "idle" };
}

/** One queue row: a queued mark keeps no name, so its kind and id label it; it is not synced yet. */
function queuedMarkView(mark: QueuedMark): QueuedMarkView {
  return { label: `${mark.kind} ${mark.id}`, state: mark.state, time: "", synced: false };
}

/**
 * Applies a panel change and draws it, then runs the optional reload and draws its result. A reload that
 * resolves false or throws runs the optional revert and draws again; with no revert the applied change stays.
 */
async function applyThenReload(
  draw: () => void,
  apply: () => void,
  reload?: () => Promise<boolean>,
  revert?: () => void,
): Promise<void> {
  apply();
  draw();
  if (reload === undefined) return;
  let ok: boolean;
  try {
    ok = await reload();
  } catch {
    ok = false;
  }
  if (!ok && revert !== undefined) revert();
  draw();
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

  /** The last review sort the core confirmed; a failed reload restores it. */
  let confirmedReviewSort: ReviewSortChoice =
    state.reviewSort ?? DEFAULT_REVIEW_SORT;
  /** The sort of the newest click; only its reply may change the panel. */
  let latestReviewSort: ReviewSortChoice = confirmedReviewSort;
  /**
   * Loads the review rows for a sort choice; true when the panel:review reply was ok.
   * The panel changes only while isCurrent() holds when the reply arrives, so a late reply for an older click writes nothing.
   */
  const fetchReview = async (
    choice: ReviewSortChoice,
    isCurrent: () => boolean = () => true,
  ): Promise<boolean> => {
    const reply = await api.runtime.sendMessage({
      type: "panel:review",
      choice,
    });
    if (!isCurrent()) return reply.ok === true;
    if (!reply.ok) {
      state.status = { kind: "error", reason: "failed" };
      return false;
    }
    state.review = reply.data as ReviewRow[];
    state.tab = "review";
    return true;
  };

  const { reloadTracks, ...trackScreens } = trackHandlers({
    state,
    send,
    draw,
    openCourseGenerate: () => courses.onOpenGenerate?.(),
    readSource: deps.readSource,
  });

  /** A client for the open session, or null when signed out. */
  const allowlistClient = (): CoreClient | null => {
    const session = state.session;
    if (session === null) return null;
    // Wrapped: the transport calls fetchImpl as a method, and a bare window fetch throws "Illegal invocation" then.
    return new CoreClient({ baseUrl: session.baseUrl, timeoutMs: REQUEST_TIMEOUT_MS, fetchImpl: (input, init) => fetch(input, init) });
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

    ...scanHandlers({ api, area: (api.storage as PanelChromeLike["storage"] | undefined)?.local, state, draw }),

    async onKnown(topicId: number, blockId?: string): Promise<MarkOutcome> {
      const reply = await api.runtime.sendMessage({
        type: "panel:known",
        topicId,
      });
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
        await reloadTracks();
        return;
      }
      draw();
    },

    /** Loads the unsynced marks and opens the Not synced marks screen. */
    async onShowQueue() {
      const session = state.session;
      if (session === null) return;
      const client = new CoreClient({ baseUrl: session.baseUrl, timeoutMs: REQUEST_TIMEOUT_MS, fetchImpl: (input, init) => fetch(input, init) });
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

    async onReview() {
      await fetchReview(state.reviewSort ?? DEFAULT_REVIEW_SORT);
      draw();
    },

    /** The choice shows at once; a failed reload restores the last confirmed sort. */
    onReviewSort(choice: ReviewSortChoice) {
      latestReviewSort = choice;
      return applyThenReload(
        draw,
        () => {
          state.reviewSort = choice;
        },
        async () => {
          const isCurrent = () => choice === latestReviewSort;
          const ok = await fetchReview(choice, isCurrent);
          // A late reply for an older click must not overwrite the newest choice.
          if (ok && isCurrent()) {
            confirmedReviewSort = choice;
            state.reviewSort = choice;
          }
          return ok;
        },
        () => {
          if (choice === latestReviewSort) state.reviewSort = confirmedReviewSort;
        },
      );
    },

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
