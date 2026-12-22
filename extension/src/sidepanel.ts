import { DEFAULT_REVIEW_SORT } from "./coreClientTypes";
import { el } from "./ui/dom";
import { renderConnection } from "./ui/panel/connection";
import { isFocusOn } from "./ui/card/focus";
import { renderJobsLine } from "./ui/panel/jobsLine";
import { routeScreen } from "./ui/panel/router";
import { TabBar } from "./ui/panel/TabBar";
import { mountPreact } from "./ui/jsx/mount";
import { EXAM_MODE_TEXT } from "./ui/strings";
import type { PanelHandlers, PanelTab } from "./types";
import type { PanelState } from "./sidepanelState";
import { restoreInputs, snapshotInputs } from "./sidepanelInputs";
import { renderCoursesView } from "./sidepanelCoursesView";
import { renderReviewQuiz } from "./sidepanelReviewView";
import { renderScanTab } from "./sidepanelViews";
import { statusText } from "./ui/panel/statusText";
import { isExamModeError, renderSettingsView } from "./sidepanelSettingsView";
import { renderTracksView } from "./trackViews";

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
 * the helper line and the import button show only while exam mode is on and the scoped flag is set (Scan tab and track detail);
 * the error line shows on every tab when exam mode has an error.
 * Settings holds no exam control. The exam result entry button is on the track detail.
 */
function drawExamControls(root: HTMLElement, state: PanelState, onOpenImport: (() => void) | undefined, scoped: boolean): void {
  if (scoped && state.examMode === true) {
    root.append(el("p", EXAM_MODE_TEXT.switchEffect, "em-switch-effect"));
    if (onOpenImport !== undefined) root.append(importEntryButton(onOpenImport));
  }
  // Exam mode errors (core unreachable, idle end) show under the header.
  const status = state.status;
  if (isExamModeError(status)) root.append(el("p", statusText(status), "status"));
}

/** Draws the panel into root: sign-in form when signed out, else the tab bar and the current tab's screen. */
export function renderPanel(root: HTMLElement, state: PanelState, handlers: PanelHandlers): void {
  const typed = snapshotInputs(root);
  drawPanel(root, state, handlers);
  // A successful save wins on the draw while state.localModel.saved is set: its stored values replace what was typed.
  // The save handler clears the flag after that draw, so later draws keep the typed values.
  if (state.localModel?.saved !== true) restoreInputs(root, typed);
}

/**
 * The sign-in or signed-out host drawn last into each panel root, with its screen id. A redraw of the
 * same screen renders into that host, so the form keeps its typed URL, error and busy state. Any other draw drops the entry.
 */
const signInHosts = new WeakMap<HTMLElement, { screen: "signin" | "signed-out"; host: HTMLElement }>();

/** The kept host of `screen` in `root`, or undefined when the last draw showed another screen. */
function keptHost(root: HTMLElement, screen: "signin" | "signed-out"): HTMLElement | undefined {
  const kept = signInHosts.get(root);
  return kept?.screen === screen ? kept.host : undefined;
}

function drawPanel(root: HTMLElement, state: PanelState, handlers: PanelHandlers): void {
  const signInKept = keptHost(root, "signin");
  const signedOutKept = keptHost(root, "signed-out");
  signInHosts.delete(root);
  root.replaceChildren();
  if (state.session === null || state.changing) {
    const prefill = state.pendingUrl ?? state.session?.baseUrl ?? "";
    // Signed out after an error shows the signed-out notice; a first run shows the sign-in form.
    if (state.session === null && state.status.kind === "error") {
      const host = routeScreen("signed-out", { prefill, host: signedOutKept }, handlers);
      signInHosts.set(root, { screen: "signed-out", host });
      root.append(host);
    } else {
      const connected = state.session !== null && state.link?.serverUp === true;
      const host = routeScreen("signin", { prefill, canCancel: state.session !== null, connected, host: signInKept }, handlers);
      signInHosts.set(root, { screen: "signin", host });
      root.append(host);
    }
    if (state.status.kind === "error" || state.status.kind === "notice") {
      root.append(el("p", statusText(state.status), "status"));
    }
    return;
  }
  if (state.queue != null) {
    root.append(routeScreen("offline-queue", { marks: state.queue }, handlers));
    return;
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
  root.append(renderConnection(state.link, () => void handlers.onTab("settings"), focusToggle, examToggle));
  if (state.link !== undefined) root.append(routeScreen("conn-detail", state.link, handlers));
  drawExamControls(root, state, handlers.onOpenExamImport, examScoped);
  root.append(mountPreact(TabBar, { current: tab, onTab: handlers.onTab }));
  // The jobs line sits under the tab bar on every other tab, so a running job stays visible and reachable.
  const jobs = renderJobsLine(state, handlers, tab);
  if (jobs !== null) root.append(jobs);
  if (tab === "review") {
    const serverDown = state.link?.serverUp === false;
    if (state.reviewQuiz != null && handlers.quizRun !== undefined) {
      root.append(renderReviewQuiz(state.reviewQuiz, handlers.quizRun));
    } else {
      root.append(
        routeScreen(
          "review",
          { rows: state.review ?? [], sort: state.reviewSort ?? DEFAULT_REVIEW_SORT, serverDown },
          { onSet: handlers.onSetConcept, onSort: handlers.onReviewSort, onQuiz: handlers.onReviewQuiz },
        ),
      );
    }
  } else if (tab === "courses") {
    root.append(renderCoursesView(state, handlers));
  } else if (tab === "tracks") {
    root.append(renderTracksView(state, handlers));
  } else if (tab === "settings") {
    root.append(renderSettingsView(state, handlers));
  } else {
    root.append(renderScanTab(state, handlers));
  }
}
