import { DEFAULT_REVIEW_SORT } from "./coreClientTypes";
import { button, el } from "./ui/dom";
import { renderConnection } from "./ui/panel/connection";
import { isFocusOn } from "./ui/card/focus";
import { renderExamModeSwitch } from "./ui/panel/examModeSwitch";
import { routeScreen } from "./ui/panel/router";
import { TabBar } from "./ui/panel/TabBar";
import { mountPreact } from "./ui/jsx/mount";
import type { PanelHandlers, PanelTab } from "./types";
import type { PanelState } from "./sidepanelState";
import { restoreInputs, snapshotInputs } from "./sidepanelInputs";
import { renderCoursesView } from "./sidepanelCoursesView";
import { renderReviewQuiz } from "./sidepanelReviewView";
import { renderScanTab } from "./sidepanelViews";
import { statusText } from "./ui/panel/statusText";
import { isExamModeError, renderSettingsView } from "./sidepanelSettingsView";
import { renderTracksView } from "./sidepanelTracks";

export type {
  PanelRow,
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

/** Panel-only exam text: the entry button that opens the exam result form. */
const EXAM_ENTRY_OPEN = "Enter exam result";

/**
 * Exam mode switch, its error line and the exam result entry button. They sit in the panel above the tab bar,
 * not in Settings: the design puts exam mode on the panel, and Settings holds no exam control.
 */
function drawExamControls(root: HTMLElement, state: PanelState, handlers: PanelHandlers): void {
  const onExamModeToggle = handlers.onExamModeToggle;
  if (onExamModeToggle !== undefined) {
    root.append(renderExamModeSwitch({ on: state.examMode === true }, { onToggle: onExamModeToggle }));
  }
  // Exam mode errors (core unreachable, idle end) show under the switch.
  const status = state.status;
  if (isExamModeError(status)) root.append(el("p", statusText(status), "status"));
  const onOpenExamEntry = handlers.onOpenExamEntry;
  if (onOpenExamEntry !== undefined) root.append(button(EXAM_ENTRY_OPEN, () => onOpenExamEntry(), "open-exam-entry"));
}

/** Draws the panel into root: sign-in form when signed out, else the tab bar and the current tab's screen. */
export function renderPanel(root: HTMLElement, state: PanelState, handlers: PanelHandlers): void {
  const typed = snapshotInputs(root);
  drawPanel(root, state, handlers);
  // A successful save wins on the draw while state.localModel.saved is set: its stored values replace what was typed.
  // The save handler clears the flag after that draw, so later draws keep the typed values.
  if (state.localModel?.saved !== true) restoreInputs(root, typed);
}

function drawPanel(root: HTMLElement, state: PanelState, handlers: PanelHandlers): void {
  root.replaceChildren();
  if (state.session === null || state.changing) {
    const prefill = state.pendingUrl ?? state.session?.baseUrl ?? "";
    // Signed out after an error shows the signed-out notice; a first run shows the sign-in form.
    if (state.session === null && state.status.kind === "error") {
      root.append(routeScreen("signed-out", { prefill }, handlers));
    } else {
      root.append(routeScreen("signin", { prefill, canCancel: state.session !== null }, handlers));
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
  root.append(renderConnection(state.link, () => void handlers.onTab("settings"), focusToggle));
  if (state.link !== undefined) root.append(routeScreen("conn-detail", state.link, handlers));
  drawExamControls(root, state, handlers);
  root.append(mountPreact(TabBar, { current: tab, onTab: handlers.onTab }));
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
