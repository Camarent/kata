import { DEFAULT_REVIEW_SORT } from "./coreClientTypes";
import { el } from "./ui/dom";
import { renderConnection } from "./ui/panel/connection";
import { monthUseOf } from "./monthUse";
import { isFocusOn } from "./ui/card/focus";
import { renderJobsLine } from "./ui/panel/jobsLine";
import { routeScreen } from "./ui/panel/router";
import { TabBar } from "./ui/panel/TabBar";
import { todaySuggestion, type FirstRunCard } from "./ui/panel/todayTab";
import { FIRST_RUN_STEPS, isFirstRunFinished } from "./firstRun";
import { CardDaily } from "./ui/card/cardDaily";
import { mountPreact } from "./ui/jsx/mount";
import { drawInScope, syncChildren } from "./ui/jsx/keptHosts";
import { EXAM_MODE_TEXT, REVIEW_TEXT } from "./ui/strings";
import type { PanelHandlers, PanelTab } from "./types";
import type { PanelState } from "./sidepanelState";
import { renderGoalsCourses, renderLibraryLists } from "./sidepanelCoursesView";
import { renderReviewQuiz } from "./sidepanelReviewView";
import { examLocked } from "./sidepanelExamMode";
import { statusText } from "./ui/panel/statusText";
import { isExamModeError, renderSettingsView } from "./sidepanelSettingsView";
import { renderTracksView } from "./trackViews";
import { weeklyPaceMessage, type PaceMessage } from "./weeklyPace";

export type {
  PanelState,
  ReviewQuizRun,
  ScanProgress,
  SettingsView,
  TrackScreen,
} from "./sidepanelState";
export type { PanelHandlers, PanelTab, ServerFormInput, SignInInput } from "./types";

/** Tab the panel shows: the review rows win over the stored tab. */
function currentTab(state: PanelState): PanelTab {
  return state.review != null ? "review" : (state.tab ?? "scan");
}

/** The Import exam control of the exam-mode panel: a plain button that opens the import screen. */
function importEntryButton(onOpenImport: () => void): HTMLElement {
  const button = el("button", EXAM_MODE_TEXT.importOpen, "btn em-import-open");
  button.type = "button";
  button.addEventListener("click", () => onOpenImport());
  return button;
}

/**
 * Exam mode helper line and error line, under the header. The switch itself is in the header row (renderConnection);
 * the helper line shows while exam mode is on and the import button shows while it is off,
 * both only when the scoped flag is set (Scan tab and track detail);
 * the error line shows on every tab when exam mode has an error.
 * Settings holds no exam control. The exam result entry button is on the track detail.
 */
function drawExamControls(out: HTMLElement[], state: PanelState, onOpenImport: (() => void) | undefined, scoped: boolean): void {
  if (scoped && state.examMode === true) {
    out.push(el("p", EXAM_MODE_TEXT.switchEffect, "em-switch-effect"));
  }
  // The import works with exam mode off; an open session makes confirm answer 409, so the button hides while exam mode is on.
  if (scoped && state.examMode !== true && onOpenImport !== undefined) out.push(importEntryButton(onOpenImport));
  // Exam mode errors (core unreachable, idle end) show under the header.
  const status = state.status;
  if (isExamModeError(status)) out.push(el("p", statusText(status), "status"));
}

/**
 * The screen identity of a draw: a change of it drops the kept hosts, so typed text and state of the old screen
 * never show on the new one (for example track detail A then B).
 */
function screenKey(state: PanelState): string {
  const trackScreen = state.trackScreen;
  const trackId = trackScreen !== null && trackScreen !== undefined && "trackId" in trackScreen ? trackScreen.trackId : null;
  return JSON.stringify([
    state.session === null,
    state.changing === true,
    currentTab(state),
    state.settingsPage ?? null,
    state.examScreen?.kind ?? null,
    trackScreen?.kind ?? null,
    trackId,
    state.coursePreview?.courseId ?? null,
    state.courseGenerate === true,
    state.listCreate != null,
    state.listScreen?.name ?? null,
    state.coursePage != null,
    state.queue != null,
    state.todaySession === true,
  ]);
}

/** Draws the panel into root: sign-in form when signed out, else the tab bar and the current tab's screen. */
export function renderPanel(root: HTMLElement, state: PanelState, handlers: PanelHandlers): void {
  drawInScope(root, screenKey(state), () => {
    syncChildren(root, drawPanel(state, handlers));
  });
}

/** The nodes of the panel for state, in order; the caller places them in the panel root. */
function drawPanel(state: PanelState, handlers: PanelHandlers): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (state.session === null || state.changing) {
    const prefill = state.pendingUrl ?? state.session?.baseUrl ?? "";
    // Signed out after an error shows the signed-out notice; a first run shows the sign-in form.
    if (state.session === null && state.status.kind === "error") {
      out.push(routeScreen("signed-out", { prefill }, handlers));
    } else {
      const connected = state.session !== null && state.link?.serverUp === true;
      out.push(routeScreen("signin", { prefill, canCancel: state.session !== null, connected }, handlers));
    }
    if (state.status.kind === "error" || state.status.kind === "notice") {
      out.push(el("p", statusText(state.status), "status"));
    }
    return out;
  }
  if (state.queue != null) {
    out.push(routeScreen("offline-queue", { marks: state.queue }, handlers));
    return out;
  }
  const tab = currentTab(state);
  const focusToggle = handlers.onFocusToggle === undefined ? undefined : {
    on: isFocusOn(state.focusEnds ?? null, Date.now),
    onToggle: () => void handlers.onFocusToggle?.(),
  };
  // The exam controls show on the Scan tab and the track detail only; other tabs keep their space above the tab bar.
  const examScoped = tab === "scan" || (tab === "tracks" && state.trackScreen?.kind === "detail");
  const onExamModeToggle = handlers.onExamModeToggle;
  const examToggle = !examScoped || onExamModeToggle === undefined ? undefined : { on: state.examMode === true, onToggle: onExamModeToggle };
  const onSettingsHome = tab === "settings" && state.settingsPage == null;
  const monthUse = state.monthUse == null ? undefined : monthUseOf(state.monthUse);
  state.headerMenu ??= { open: false };
  out.push(renderConnection(state.link, () => void handlers.onTab("settings"), focusToggle, examToggle, onSettingsHome, monthUse, state.headerMenu));
  if (state.link !== undefined) out.push(routeScreen("conn-detail", state.link, handlers));
  drawExamControls(out, state, handlers.onOpenExamImport, examScoped);
  out.push(mountPreact(TabBar, { current: tab, onTab: handlers.onTab }));
  // The jobs line sits under the tab bar on every other tab, so a running job stays visible and reachable.
  const jobs = renderJobsLine(state, handlers, tab);
  if (jobs !== null) out.push(jobs);
  if (tab === "today" && state.todaySession === true) {
    // The daily session replaces the suggestion; its kept host keeps the typed answer across redraws.
    out.push(mountPreact(CardDaily, { api: handlers.dailyApi, onBack: () => void handlers.onEndDaily?.() }));
  } else if (tab === "today") {
    out.push(
      routeScreen(
        "today",
        {
          suggestion: todaySuggestion(state),
          error: state.today?.dailyError,
          lowerQuestions: state.lowerQuestions,
          lowerQuestionError: state.lowerQuestionError,
          pace: weeklyPaceCard(state),
          firstRun: firstRunCard(state, handlers),
        },
        {
          onOpen: handlers.onTab,
          onStartDaily: handlers.onStartDaily,
          onOpenPath: handlers.onOpenLessonPath,
          onAnswerLowerQuestion: handlers.onAnswerLowerQuestion,
          onPaceGotIt: handlers.onPaceGotIt,
        },
      ),
    );
  }
  else if (tab === "review") out.push(...renderLibraryTab(state, handlers));
  else if (tab === "tracks") out.push(...renderGoalsTab(state, handlers));
  else if (tab === "settings") out.push(renderSettingsView(state, handlers));
  else out.push(routeScreen("scan-tab", state, handlers));
  return out;
}

/** The Today tab's weekly pace card: none in exam mode; else the weekly check over the loaded dated goals. */
function weeklyPaceCard(state: PanelState): PaceMessage | null {
  if (state.examMode === true) return null;
  return weeklyPaceMessage({
    goals: state.paceGoals ?? [],
    lastDismissedAt: state.paceDismissedAt ?? null,
    now: Date.now(),
  });
}

/**
 * The Today tab's first-run card, or undefined when no run is on or the run is finished. A step is done when its
 * stored flag is set or its fact holds now: a dated goal, a model, a scanned concept. Goal opens Goals, model opens
 * the Models page, first page opens This page; Skip ends the run.
 */
function firstRunCard(state: PanelState, handlers: PanelHandlers): FirstRunCard | undefined {
  const record = state.firstRun;
  if (record === null || record === undefined) return undefined;
  const steps = {
    goal: record.steps.goal || (state.paceGoals ?? []).length > 0,
    model: record.steps.model || state.modelReady === true,
    firstPage: record.steps.firstPage || (state.graph?.concepts ?? []).length > 0,
  };
  if (isFirstRunFinished({ skipped: record.skipped, steps })) return undefined;
  return {
    steps: FIRST_RUN_STEPS.map((step) => ({ step, done: steps[step] })),
    onOpen: (step) => {
      if (step === "model") return handlers.onOpenSettingsPage?.("models");
      return handlers.onTab(step === "goal" ? "tracks" : "scan");
    },
    onSkip: () => handlers.onFirstRunSkip?.(),
  };
}

/** Goals tab: an open track screen replaces the tracks list and the courses section; an open course screen replaces both too. */
function renderGoalsTab(state: PanelState, handlers: PanelHandlers): HTMLElement[] {
  if (state.trackScreen != null) return [renderTracksView(state, handlers)];
  const courses = renderGoalsCourses(state, handlers);
  if (courses.subScreenOpen) return [courses.element];
  return [renderTracksView(state, handlers), courses.element];
}

/** Library tab: an open list screen replaces the lists and the concept tree; the tree shows its quiz run, or its load-failed line. */
function renderLibraryTab(state: PanelState, handlers: PanelHandlers): HTMLElement[] {
  const lists = renderLibraryLists(state, handlers);
  if (lists.subScreenOpen) return [lists.element];
  return [lists.element, ...conceptTreeNodes(state, handlers)];
}

/** The concept tree of the Library tab: its quiz run when one is open, else the tree; a failed load adds its line above. */
function conceptTreeNodes(state: PanelState, handlers: PanelHandlers): HTMLElement[] {
  if (!examLocked(state) && state.reviewQuiz != null && handlers.quizRun !== undefined) {
    return [renderReviewQuiz(state.reviewQuiz, handlers.quizRun)];
  }
  const tree = routeScreen(
    "review",
    {
      rows: state.review ?? [],
      sort: state.reviewSort ?? DEFAULT_REVIEW_SORT,
      serverDown: state.link?.serverUp === false,
      evidence: state.conceptEvidence ?? null,
    },
    {
      onSet: handlers.onSetConcept,
      onSort: handlers.onReviewSort,
      onQuiz: handlers.onReviewQuiz,
      onToggleEvidence: handlers.onToggleConceptEvidence,
      onReloadEvidence: handlers.onReloadConceptEvidence,
    },
  );
  return state.reviewFailed === true ? [el("p", REVIEW_TEXT.loadFailed, "status"), tree] : [tree];
}
