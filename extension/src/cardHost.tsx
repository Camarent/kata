import { render, type ComponentChild } from "preact";
import { CardMain, type PageCounts } from "./ui/card/cardMain";
import type { ScanStatus } from "./ui/card/cardScan";
import { CARD_QUIZ_MAX_QUESTIONS, CardQuiz, type QuizStatus } from "./ui/card/cardQuiz";
import { startRun, type ChoiceRun } from "./ui/choiceQuizRun";
import {
  chooseAnswer,
  markKnown,
  nextQuestion,
  type ChoiceQuizSend,
  type ChoiceQuizStore,
} from "./ui/choiceQuizController";
import {
  CardAssistant,
  type AssistantApi,
  type CalibrationWiring,
} from "./ui/card/cardAssistant";
import { CardDaily, type DailyApi } from "./ui/card/cardDaily";
import type { CalibrationApi } from "./ui/card/cardCalibrate";
import { contentExamMode, toggleExamMode } from "./examModeContent";
import { isFocusOn } from "./ui/card/focus";
import { PageChanged } from "./ui/overlay/pageChanged";
import { createShadowHost, setOverlayTheme } from "./ui/overlay/shadowHost";
import type { RuntimeLike } from "./messages";
import type { JokeSchedule, Theme } from "./settingsStore";
import { placeCards, type AnchorRect } from "./cardPlacement";
import { createFocus } from "./cardFocus";
import { createProgress } from "./cardProgress";
import { createScanRun } from "./cardScanRun";
import { requestMarkKnown, requestMiniQuiz, requestMiniQuizAnswer } from "./cardRequests";
import { MINI_QUIZ_TIMEOUT_MS } from "./ui/quizStrings";

export { newConceptLabels } from "./cardRequests";

/** The mini quiz wait lives in ui/quizStrings, shared with the panel quizzes; re-exported for the card tests. */
export { MINI_QUIZ_TIMEOUT_MS };

/** The part of `chrome.runtime` the card needs: send one message to the background script, and hear its scan progress. */
export interface CardRuntime {
  sendMessage(message: unknown): Promise<unknown>;
  /** Hears `scan:progress` while a scan runs; absent in a runtime that never reports progress. Removal is optional. */
  onMessage?: RuntimeLike["onMessage"] & {
    removeListener?: RuntimeLike["onMessage"]["addListener"];
  };
}

/** Actions that need the browser side panel or a backend call not wired yet; default to no-ops. */
export interface CardHostOptions {
  onOpenPanel?: () => void;
  /** The assistant calls of the card screen; without it every call fails and the screen shows the error text. */
  assistant?: AssistantApi;
  /** The calibration run of the assistant's Calibrate button: its client and the page concept. Absent: Calibrate posts its turn only. */
  calibrationApi?: CalibrationApi;
  /** The daily session client: its item count shows as the main card's daily line, and the line opens the session. Absent: no daily line. */
  daily?: DailyApi;
  /** Runs after each scan that found concepts; the page script starts watching for page changes. */
  onScanned?: () => void;
  /** Called when an undoable action happens (`undo` reverts it) or is gone (`null`). */
  onUndoable?: (undo: (() => void) | null) => void;
  /** False while exam mode is on: no joke is asked for and none is shown. Default: allowed. */
  jokeAllowed?: () => boolean;
  /** Decides whether a joke is due and records each one shown. Absent: no joke is asked for. */
  jokeSchedule?: JokeSchedule;
  /** Runs on each scan status the scan card shows (scanning, done, empty, error, serverDown). */
  onScanStatus?: (status: ScanStatus) => void;
  /** Runs when the main card's cross closes the card: the pin collapses to its icon, which opens the card again. */
  onCollapse?: () => void;
  /** The plugin theme setting; written to the host as data-theme so the overlay tokens follow it, not the page. Absent: the page's colour scheme decides. */
  theme?: Theme;
  /** Stored focus mode end time (epoch ms) read on mount; null or absent means focus is off. */
  focusEnds?: number | null;
  /** Runs when the card turns focus mode on, off or back to the earlier value (undo), so the stored value follows. */
  onFocusWrite?: (endsAt: number | null) => void;
  /** Runs after each scan, focus change and server-down change with the page facts the pin bar shows. */
  onPageInfo?: (info: PageInfo) => void;
}

/** Page-wide state the cards hold: focus mode on, and the core unreachable (the last scan found it down). */
export interface PageState {
  focusOn: boolean;
  offline: boolean;
}

/** Page facts the pin bar shows: new concepts of the last scan (null before one), focus mode, and the core unreachable. */
export interface PageInfo {
  newCount: number | null;
  focusOn: boolean;
  serverDown: boolean;
}

export interface CardHost {
  /** Host element of the shadow root the cards, the page-changed prompt and the pin are drawn into. */
  readonly element: HTMLElement;
  /** The shadow root itself; the pin mounts into it too. */
  readonly shadow: ShadowRoot;
  /** Focus mode and core state as the cards last saw them; the section quiz pin reads it. */
  pageState(): PageState;
  /** Shows the main card. */
  open(): void;
  /** True while the main card is shown; the pin's mascot toggles on it. */
  isOpen(): boolean;
  /** Hides the card (the page-changed prompt stays). */
  close(): void;
  /** Shows the page-changed prompt; its action rescans, Back dismisses it. */
  pageChanged(): void;
  /** Runs the concept scan, as the card's scan button does. */
  scan(): void;
  /** Stops the running scan: tells the background to end it and drops its result. */
  cancelScan(): void;
  /** Writes the plugin theme to the host as data-theme; undefined removes it, so the page's colour scheme decides. */
  setTheme(theme: Theme | undefined): void;
  /** Takes a focus mode end time set elsewhere (the panel or another tab); does not write it back. */
  setFocusEnds(endsAt: number | null): void;
  /** Places the cards beside the pin's box; kept until the next call and measured again on each repaint. */
  anchorTo(rect: AnchorRect): void;
  /** Removes the container. */
  dispose(): void;
}

/** What the card screen needs from the wired modules: shared state as getters, actions as callbacks. */
interface CardScreenDeps {
  doc: Document;
  container: HTMLElement;
  /** Places the container beside the pin; called on each repaint. */
  place(): void;
  getCounts(): PageCounts | null;
  /** Looks up whether the page has a stored scan; the main card repaints with the answer. */
  checkStored(): Promise<boolean | null>;
  getStored(): boolean;
  /** Today's daily item count for the main card's daily line; undefined: no line. */
  getDailyCount(): number | undefined;
  /** Opens today's five minutes, the daily session. */
  showDaily(): void;
  getTopGaps(): string[];
  getServerDown(): boolean;
  getFocusOn(): boolean;
  scan(): void;
  showSummary(): void;
  showFocus(): void;
  /** Opens the on-page quiz card: the mini quiz questions drawn into the card shadow root. */
  showQuiz(): void;
  /** Opens the assistant screen of the card. */
  showAssistant(): void;
  onOpenPanel(): void;
  onCollapse?(): void;
}

/** The screens drawn into the card container and the host's open/close/escape actions on them. */
interface CardScreen {
  draw(card: ComponentChild, scan?: boolean): void;
  paint(): void;
  /** Replaces the shown card without dropping a joke cloud or the exam watch; used by scan progress. */
  repaint(card: ComponentChild): void;
  showMain(): void;
  repaintMain(): void;
  showPageChanged(): void;
  collapse(): void;
  isMainShown(): boolean;
  hasCard(): boolean;
  isCurrent(card: ComponentChild): boolean;
  isScanShown(): boolean;
  isDisposed(): boolean;
  setJoke(joke: ComponentChild): void;
  dispose(): void;
}

/**
 * Owns what is drawn into the card container — the current card, the page-changed prompt, the joke cloud —
 * and the main card's exam-mode watch. The scan and focus modules reach it through callbacks.
 */
function createCardScreen(deps: CardScreenDeps): CardScreen {
  let prompt: ComponentChild = null;
  let joke: ComponentChild = null;
  let current: ComponentChild = null;
  /** True while the scan card is the shown screen: progress events then repaint it. */
  let scanShown = false;
  let mainShown = false;
  /** Removes the exam-mode listener of the main card; set only while the main card is the shown screen. */
  let stopExamWatch: (() => void) | undefined;
  let disposed = false;

  const paint = (): void => {
    render(
      <>
        {current}
        {prompt}
        {joke}
      </>,
      deps.container,
    );
    deps.place();
  };
  /** Shows `card` (or none); a joke cloud never outlives the screen it was added to. `scan` marks the scan card. */
  const draw = (card: ComponentChild, scan = false): void => {
    stopExamWatch?.();
    stopExamWatch = undefined;
    current = card;
    joke = null;
    scanShown = scan;
    mainShown = false;
    paint();
  };
  const mainCard = (): ComponentChild => (
    <CardMain
      state={{
        counts: deps.getCounts(),
        storedScan: deps.getStored(),
        topGaps: deps.getTopGaps(),
        serverDown: deps.getServerDown(),
        focusOn: deps.getFocusOn(),
        examOn: contentExamMode().isOn(),
        dailyCount: deps.getDailyCount(),
      }}
      actions={{
        onScan: deps.scan,
        onSummary: deps.showSummary,
        onQuiz: deps.showQuiz,
        onFocus: deps.showFocus,
        onAssistant: deps.showAssistant,
        onDaily: deps.showDaily,
        onExamToggle: () => toggleExamMode(!contentExamMode().isOn()),
        onOpenPanel: deps.onOpenPanel,
        onCollapse: collapse,
      }}
    />
  );
  const repaint = (card: ComponentChild): void => {
    current = card;
    paint();
  };
  /** Repaints the main card in place when exam mode changes, as the pin does. */
  const repaintMain = (): void => {
    repaint(mainCard());
  };
  const showMain = (): void => {
    draw(mainCard());
    mainShown = true;
    // The exam button follows the flag while the main card is shown; draw drops this listener with the screen.
    stopExamWatch = contentExamMode().subscribe(repaintMain);
    // The stored-scan answer lands after the first paint: the main card repaints once it is known.
    void deps.checkStored().then(() => {
      if (mainShown) repaintMain();
    });
  };
  /** The main card's cross: the card closes and the pin goes to its icon. */
  const collapse = (): void => {
    draw(null);
    deps.onCollapse?.();
  };
  // Escape closes the main card the way its cross does: the card hides and the pin goes to its icon.
  // A key the page already handled (defaultPrevented) is left to the page, so its dialogs keep Escape.
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && mainShown && !event.defaultPrevented)
      collapse();
  };
  deps.doc.addEventListener("keydown", onEscape);
  return {
    draw,
    paint,
    repaint,
    showMain,
    repaintMain,
    showPageChanged(): void {
      // One card at a time: a scan or found-concepts card closes before the prompt shows. The main card
      // stays (its exam button follows the flag while the prompt is open).
      if (!mainShown) draw(null);
      prompt = (
        <PageChanged
          actions={{
            onAction: () => {
              prompt = null;
              deps.scan();
            },
            onBack: () => {
              prompt = null;
              paint();
            },
          }}
        />
      );
      paint();
    },
    collapse,
    isMainShown: () => mainShown,
    hasCard: () => current !== null,
    isCurrent: (card) => current === card,
    isScanShown: () => scanShown,
    isDisposed: () => disposed,
    setJoke: (next) => {
      joke = next;
    },
    dispose(): void {
      disposed = true;
      deps.doc.removeEventListener("keydown", onEscape);
      stopExamWatch?.();
      stopExamWatch = undefined;
      render(null, deps.container);
    },
  };
}

/** Id of the host element of the card shadow root. */
const CARD_HOST_ID = "kata-card-host";

/** The assistant api used when the host gets none: every call rejects, so the screen shows the shared error text. */
const UNWIRED_ASSISTANT_MESSAGE = "assistant not wired";
const UNWIRED_ASSISTANT: AssistantApi = {
  startStudyAssistant: () =>
    Promise.reject(new Error(UNWIRED_ASSISTANT_MESSAGE)),
  postStudyAssistantTurn: () =>
    Promise.reject(new Error(UNWIRED_ASSISTANT_MESSAGE)),
};

/**
 * Mounts the page cards (main, scan, summary) and the page-changed prompt into one shadow root on
 * the page body (createShadowHost); the card stylesheet is that shadow root's overlay stylesheet.
 * Scan data comes from the background script (`panel:scanConcepts`); the cards redraw on each step.
 * The screens and state live in the card modules (cardPlacement, cardRequests, cardFocus, cardProgress,
 * cardScanRun); this function wires them together.
 */
export function mountCardHost(
  doc: Document,
  runtime: CardRuntime,
  options: CardHostOptions = {},
): CardHost {
  const shadowHost = createShadowHost(doc, CARD_HOST_ID);
  shadowHost.host.className = "kata-card-host";
  // The plugin setting wins over the page's colour scheme on every overlay host of the document.
  const setTheme = (theme: Theme | undefined): void => {
    setOverlayTheme(doc, theme);
  };
  setTheme(options.theme);
  const container = doc.createElement("div");
  // The container is the one anchored box: the cards, the page-changed prompt and the joke cloud sit in it.
  container.style.position = "fixed";
  container.style.zIndex = "var(--z-menu)";
  shadowHost.shadow.append(container);
  let anchor: AnchorRect | null = null;
  let dailyCount: number | undefined;
  const screen = createCardScreen({
    doc,
    container,
    place: () => placeCards(container, anchor),
    getCounts: () => run.counts(),
    checkStored: () => run.checkStored(),
    getStored: () => run.storedScan(),
    getDailyCount: () => dailyCount,
    showDaily,
    getTopGaps: () => run.topGaps(),
    getServerDown: () => run.serverDown(),
    getFocusOn: () => isFocusOn(focus.focusEnds(), Date.now),
    scan: () => void run.scan(),
    showSummary: () => void run.showSummary(),
    showFocus: () => focus.showFocus(),
    showQuiz,
    showAssistant,
    onOpenPanel: options.onOpenPanel ?? ((): void => undefined),
    onCollapse: options.onCollapse,
  });
  /** The quiz run the card shows. Kept here, not in the component, so a redraw keeps the progress. */
  let quizRun: ChoiceRun | null = null;
  const quizActions = {
    onStop: () => {
      // Dropping the run makes replies still in flight miss their guard.
      quizRun = null;
      screen.showMain();
    },
    onRetry: () => showQuiz(),
    onCollapse: () => {
      // The cross drops the run like Stop does, then closes the card as the main card's cross does.
      quizRun = null;
      screen.collapse();
    },
    onChoose: (choice: number) => chooseQuizAnswer(choice),
    onNext: () => nextQuizQuestion(),
    onMarkKnown: (conceptId: number) => markQuizConceptKnown(conceptId),
  };
  /** Draws the quiz run as it stands now. */
  function drawQuizRun(): void {
    if (quizRun !== null) screen.draw(<CardQuiz status={{ kind: "ready", run: quizRun }} actions={quizActions} />);
  }
  /** The card's run store: the run the card holds, redrawn on each write; null means no run is open. */
  const quizStore: ChoiceQuizStore = {
    read: () => quizRun ?? undefined,
    write: (run) => {
      quizRun = run;
      drawQuizRun();
    },
  };
  /** The card's sends for the quiz run: one answer request and one Mark as Known request over the runtime. */
  const quizSends: ChoiceQuizSend = {
    answer: (questionId, choice) => requestMiniQuizAnswer(runtime, questionId, choice),
    markKnown: (conceptId) => requestMarkKnown(runtime, conceptId),
  };
  /** Picks a choice: draws the pick, sends the answer, and counts it when the reply comes back. */
  function chooseQuizAnswer(choice: number): void {
    chooseAnswer(quizStore, quizSends, choice);
  }
  function nextQuizQuestion(): void {
    nextQuestion(quizStore);
  }
  /** Marks a concept known once: the send is made only from an idle or refused mark. */
  function markQuizConceptKnown(conceptId: number): void {
    markKnown(quizStore, quizSends, conceptId);
  }
  /** Reads today's item count for the main card's daily line; a failed read leaves the line out. */
  function loadDailyCount(): void {
    const daily = options.daily;
    if (daily === undefined) return;
    void daily
      .getStudyDaily()
      .then((out) => {
        dailyCount = out.items.length;
        if (!screen.isDisposed() && screen.isMainShown()) screen.repaintMain();
      })
      .catch(() => {
        // A failed or malformed read (no items) leaves the line out.
        dailyCount = undefined;
      });
  }
  /** Today's five minutes: draws the daily session; its back returns to the main card. */
  function showDaily(): void {
    const daily = options.daily;
    if (daily === undefined) return;
    screen.draw(<CardDaily api={daily} onBack={() => screen.showMain()} />);
  }
  loadDailyCount();
  const assistantApi: AssistantApi = options.assistant ?? UNWIRED_ASSISTANT;
  /**
   * The Calibrate and Explain it back wiring: the client and the study concept the last scan matched. Absent when
   * no calibration client is wired; unmatched (no scan yet, none or several matches) keeps the buttons off with a reason.
   */
  function calibrationWiring(): CalibrationWiring | undefined {
    const calibrationApi = options.calibrationApi;
    if (calibrationApi === undefined) return undefined;
    const match = run.studyMatch();
    if (match === null || match.status === "none")
      return { kind: "unmatched", reason: "none" };
    if (match.status === "ambiguous")
      return { kind: "unmatched", reason: "ambiguous" };
    return { kind: "matched", api: calibrationApi, conceptId: match.conceptId };
  }
  /** The card's assistant entry: draws the assistant screen; its calls read the page url, title and selection at call time. */
  function showAssistant(): void {
    screen.draw(
      <CardAssistant
        api={assistantApi}
        calibration={calibrationWiring}
        context={() => ({
          pageUrl: doc.location.href,
          pageTitle: doc.title,
          selection: doc.getSelection()?.toString() ?? "",
        })}
        daily={options.daily}
        onBack={() => screen.showMain()}
      />,
    );
  }
  /**
   * The card's Quiz button and Retry: draws the quiz card, then fills it when the mini quiz reply arrives.
   * A refused reply or one that misses MINI_QUIZ_TIMEOUT_MS shows the error line with Retry.
   */
  function showQuiz(): void {
    quizRun = null;
    const loading = (
      <CardQuiz status={{ kind: "loading" }} actions={quizActions} />
    );
    screen.draw(loading);
    // The user stopped the quiz or moved to another card while waiting: drop the status.
    const settle = (status: QuizStatus): void => {
      clearTimeout(timer);
      if (!screen.isCurrent(loading)) return;
      if (status.kind === "ready") quizRun = status.run;
      screen.draw(<CardQuiz status={status} actions={quizActions} />);
    };
    const timer = setTimeout(
      () => settle({ kind: "error" }),
      MINI_QUIZ_TIMEOUT_MS,
    );
    void requestMiniQuiz(runtime, doc.location.href).then((questions) => {
      if (questions === null) settle({ kind: "error" });
      else if (questions.length === 0) settle({ kind: "empty" });
      else
        settle({
          kind: "ready",
          run: startRun(questions.slice(0, CARD_QUIZ_MAX_QUESTIONS)),
        });
    });
  }
  const focus = createFocus(
    {
      isDisposed: () => screen.isDisposed(),
      hasCard: () => screen.hasCard(),
      getPinNewCount: () => run.pinNewCount(),
      getServerDown: () => run.serverDown(),
      draw: screen.draw,
      showMain: screen.showMain,
      onPageInfo: options.onPageInfo,
      onFocusWrite: options.onFocusWrite,
      onUndoable: options.onUndoable,
    },
    options.focusEnds ?? null,
  );
  const run = createScanRun({
    runtime,
    doc,
    getFocusEnds: () => focus.focusEnds(),
    isScanShown: () => screen.isScanShown(),
    isCurrent: screen.isCurrent,
    reportPage: () => focus.reportPage(),
    draw: screen.draw,
    showMain: screen.showMain,
    collapse: screen.collapse,
    onCollapse: options.onCollapse,
    setJoke: screen.setJoke,
    paint: screen.paint,
    onOpenPanel: options.onOpenPanel ?? ((): void => undefined),
    onScanned: options.onScanned,
    onScanStatus: options.onScanStatus,
    jokeAllowed: options.jokeAllowed,
    jokeSchedule: options.jokeSchedule,
  });
  const progress = createProgress({
    isDisposed: () => screen.isDisposed(),
    isScanShown: () => screen.isScanShown(),
    repaintScan: (status) => screen.repaint(run.scanCard(status)),
    onScanStatus: options.onScanStatus,
  });
  const host: CardHost = {
    element: shadowHost.host,
    shadow: shadowHost.shadow,
    open: screen.showMain,
    isOpen: () => screen.isMainShown(),
    close: () => screen.draw(null),
    pageChanged: () => {
      run.dropStudyMatch();
      screen.showPageChanged();
    },
    scan: () => void run.scan(),
    cancelScan: () => run.cancelScan(),
    pageState: (): PageState => ({
      focusOn: isFocusOn(focus.focusEnds(), Date.now),
      offline: run.serverDown(),
    }),
    setTheme,
    setFocusEnds(endsAt: number | null): void {
      if (screen.isDisposed()) return;
      focus.setFocusEnds(endsAt);
      if (screen.isMainShown()) screen.repaintMain();
    },
    anchorTo(rect: AnchorRect): void {
      if (screen.isDisposed()) return;
      anchor = rect;
      placeCards(container, anchor);
    },
    dispose(): void {
      screen.dispose();
      focus.dispose();
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      runtime.onMessage?.removeListener?.(progress.onProgress);
      shadowHost.host.remove();
    },
  };
  // A card that grows after placement (a question, a result) is placed again, so it stays off the pin and
  // inside the window. The ResizeObserver covers layout-driven growth; the MutationObserver covers render-driven
  // growth (a component re-renders inside the container) and delivers as a microtask, not only when the browser
  // produces a frame, so headless pages re-place too.
  // The observer callback defers the re-placement to a frame: placing the card sets maxHeight on the observed
  // container, and a size change made inside the observer callback is undelivered (ResizeObserver loop error).
  // A frame pending when the host is disposed does nothing.
  const rePlace = (): void => {
    if (screen.isDisposed()) return;
    placeCards(container, anchor);
  };
  const resizeObserver =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => requestAnimationFrame(rePlace));
  resizeObserver?.observe(container);
  const mutationObserver =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(rePlace);
  mutationObserver?.observe(container, { childList: true, subtree: true, characterData: true });
  runtime.onMessage?.addListener(progress.onProgress);
  return host;
}
