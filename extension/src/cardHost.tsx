import { render, type ComponentChild } from "preact";
import { CardMain, type PageCounts } from "./ui/card/cardMain";
import { CardScan, type ScanProgress, type ScanStatus } from "./ui/card/cardScan";
import { CardSummary, type SummaryStatus } from "./ui/card/cardSummary";
import { FocusConfirm, isFocusOn } from "./ui/card/focus";
import { contentExamMode, toggleExamMode } from "./examModeContent";
import { JokeCloud } from "./ui/card/jokeCloud";
import { PageChanged } from "./ui/overlay/pageChanged";
import { createShadowHost } from "./ui/overlay/shadowHost";
import { scanBlocks } from "./scanner";
import type { ConceptScanError, ConceptScanResult, ScanChunkState } from "./conceptScan";
import type { Joke, SummaryReply } from "./coreClientTypes";
import type { JokeSchedule, Theme } from "./settingsStore";
import { FINAL_CHUNK_STATES, isScanProgressMessage, scanEnded, type PanelReply, type RuntimeLike } from "./messages";

/** The part of `chrome.runtime` the card needs: send one message to the background script, and hear its scan progress. */
export interface CardRuntime {
  sendMessage(message: unknown): Promise<unknown>;
  /** Hears `scan:progress` while a scan runs; absent in a runtime that never reports progress. Removal is optional. */
  onMessage?: RuntimeLike["onMessage"] & { removeListener?: RuntimeLike["onMessage"]["addListener"] };
}

/** Actions that need the browser side panel or a backend call not wired yet; default to no-ops. */
export interface CardHostOptions {
  onOpenPanel?: () => void;
  onQuiz?: () => void;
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

/** The pin's box in viewport coordinates; the cards are placed against it. */
type AnchorRect = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

/** Gap between the pin's box and the cards, in px. shortcut: a literal, not the --space-2 token; read the token from CSS when the cards need it. */
const CARD_PIN_GAP_PX = 8;

/**
 * Top-left of a box of `size` beside `anchor`: above the anchor with right edges aligned; below it when there is
 * no room above; left-aligned to the anchor when there is no room to its left. Clamped inside the viewport.
 */
function anchoredBox(
  anchor: AnchorRect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const above = anchor.top - CARD_PIN_GAP_PX - size.height;
  const top = above >= 0 ? above : anchor.bottom + CARD_PIN_GAP_PX;
  const right = anchor.right - size.width;
  const left = right >= 0 ? right : anchor.left;
  return {
    left: Math.max(0, Math.min(left, viewport.width - size.width)),
    top: Math.max(0, Math.min(top, viewport.height - size.height)),
  };
}

/** Counts concepts of a scan result by state; a concept with no id is counted once per mention. */
function countConcepts(result: ConceptScanResult): PageCounts {
  const counts: PageCounts = { new: 0, learning: 0, known: 0 };
  for (const block of result.blocks) {
    if (block.skipped) continue;
    for (const concept of block.concepts) counts[concept.state] += 1;
  }
  return counts;
}

/** Labels of the new concepts of a scan result, distinct, in page order. */
export function newConceptLabels(result: ConceptScanResult): string[] {
  const labels: string[] = [];
  for (const block of result.blocks) {
    if (block.skipped) continue;
    for (const concept of block.concepts) {
      if (concept.state === "new" && !labels.includes(concept.label)) labels.push(concept.label);
    }
  }
  return labels;
}

/** Runs the concept scan through the background script and maps its reply to a card status. */
async function requestScan(runtime: CardRuntime): Promise<ScanStatus & { counts?: PageCounts; topGaps?: string[] }> {
  let reply: PanelReply;
  try {
    reply = (await runtime.sendMessage({ type: "panel:scanConcepts" })) as PanelReply;
  } catch {
    return { kind: "serverDown" };
  }
  if (!reply || !reply.ok || reply.data == null) return { kind: "error" };
  const data = reply.data as ConceptScanResult | ConceptScanError;
  if ("error" in data) return { kind: "error" };
  // No chunk extracted and at least one failed (job failed or timed out): the scan failed, not an empty page.
  const states = (data.chunks ?? []).map((chunk) => chunk.state);
  if (states.includes("failed") && !states.includes("done")) return { kind: "error" };
  const counts = countConcepts(data);
  if (counts.new + counts.learning + counts.known === 0) return { kind: "empty" };
  return { kind: "done", counts, topGaps: newConceptLabels(data) };
}

/**
 * Asks the background script for the page summary (`panel:requestSummary`) and maps the reply to a
 * card status. A queued job (`{ id }`) shows the loading text: the card does not poll the job, so the
 * user opens the summary again to get the result.
 */
export async function requestSummary(runtime: CardRuntime, url: string, text: string): Promise<SummaryStatus> {
  let reply: PanelReply;
  try {
    reply = (await runtime.sendMessage({ type: "panel:requestSummary", url, text })) as PanelReply;
  } catch {
    return { kind: "error" };
  }
  if (!reply || !reply.ok || reply.data == null) return { kind: "error" };
  const data = reply.data as SummaryReply;
  if ("id" in data) return { kind: "queued" };
  return { kind: "ready", text: data.summary, topics: [] };
}

/** Id of the host element of the card shadow root. */
const CARD_HOST_ID = "kata-card-host";

/**
 * Mounts the page cards (main, scan, summary) and the page-changed prompt into one shadow root on
 * the page body (createShadowHost); the card stylesheet is that shadow root's overlay stylesheet.
 * Scan data comes from the background script (`panel:scanConcepts`); the cards redraw on each step.
 */
export function mountCardHost(doc: Document, runtime: CardRuntime, options: CardHostOptions = {}): CardHost {
  const shadowHost = createShadowHost(doc, CARD_HOST_ID);
  shadowHost.host.className = "kata-card-host";
  // The overlay tokens read this attribute on :host: the plugin setting wins over the page's colour scheme.
  const setTheme = (theme: Theme | undefined): void => {
    if (theme === undefined) shadowHost.host.removeAttribute("data-theme");
    else shadowHost.host.setAttribute("data-theme", theme);
  };
  setTheme(options.theme);
  const container = doc.createElement("div");
  // The container is the one anchored box: the cards, the page-changed prompt and the joke cloud sit in it.
  container.style.position = "fixed";
  container.style.zIndex = "var(--z-menu)";
  shadowHost.shadow.append(container);
  let anchor: AnchorRect | null = null;
  const placeCards = (): void => {
    if (anchor === null) return;
    const size = { width: container.offsetWidth, height: container.offsetHeight };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const { left, top } = anchoredBox(anchor, size, viewport);
    container.style.left = `${left}px`;
    container.style.top = `${top}px`;
  };
  const onOpenPanel = options.onOpenPanel ?? ((): void => undefined);
  const onQuiz = options.onQuiz ?? ((): void => undefined);

  let counts: PageCounts | null = null;
  /** Labels of the new concepts of the last done scan, shown as the card's top gaps. Kept like counts: a page change or a stopped scan does not clear them. */
  let topGaps: string[] = [];
  /** New concepts the pin shows: from the current scan only, null after an empty, failed or stopped scan. */
  let pinNewCount: number | null = null;
  let serverDown = false;
  /** End time of focus mode (epoch ms), null when focus is off. Starts from the stored value. */
  let focusEnds: number | null = options.focusEnds ?? null;
  let prompt: ComponentChild = null;
  let joke: ComponentChild = null;
  let current: ComponentChild = null;
  /** True while the scan card is the shown screen: progress events then repaint it. */
  let scanShown = false;
  /** Counts started scans; a scan whose number is no longer the latest was stopped or replaced. */
  let scanRun = 0;
  /** Removes the exam-mode listener of the main card; set only while the main card is the shown screen. */
  let stopExamWatch: (() => void) | undefined;
  let disposed = false;
  /** Wakes the report when focus mode ends, so the pin stops saying focus is on without a scan. */
  let focusExpiry: ReturnType<typeof setTimeout> | undefined;
  /** Tells the pin the page facts it shows; called after each scan, focus change and server-down change. */
  const reportPage = (): void => {
    clearTimeout(focusExpiry);
    focusExpiry = undefined;
    if (disposed) return;
    options.onPageInfo?.({ newCount: pinNewCount, focusOn: isFocusOn(focusEnds, Date.now), serverDown });
    if (focusEnds !== null && focusEnds > Date.now()) {
      focusExpiry = setTimeout(reportPage, focusEnds - Date.now());
    }
  };

  const paint = (): void => {
    render(
      <>
        {current}
        {prompt}
        {joke}
      </>,
      container,
    );
    placeCards();
  };
  let mainShown = false;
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
        counts,
        topGaps,
        serverDown,
        focusOn: isFocusOn(focusEnds, Date.now),
        examOn: contentExamMode().isOn(),
      }}
      actions={{
        onScan: () => void scan(),
        onSummary: showSummary,
        onQuiz,
        onFocus: showFocus,
        onExamToggle: () => toggleExamMode(!contentExamMode().isOn()),
        onOpenPanel,
        onCollapse: collapseCard,
      }}
    />
  );
  /** Repaints the main card in place when exam mode changes, as the pin does. */
  const repaintMain = (): void => {
    current = mainCard();
    paint();
  };
  const showMain = (): void => {
    draw(mainCard());
    mainShown = true;
    // The exam button follows the flag while the main card is shown; draw drops this listener with the screen.
    stopExamWatch = contentExamMode().subscribe(repaintMain);
  };
  /** The main card's cross: the card closes and the pin goes to its icon. */
  const collapseCard = (): void => {
    host.close();
    options.onCollapse?.();
  };
  // Escape closes the main card the way its cross does: the card hides and the pin goes to its icon.
  // A key the page already handled (defaultPrevented) is left to the page, so its dialogs keep Escape.
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && mainShown && !event.defaultPrevented) collapseCard();
  };
  doc.addEventListener("keydown", onEscape);
  const showFocus = (): void => {
    draw(
      <FocusConfirm
        endsAt={focusEnds}
        clock={Date.now}
        actions={{
          onTurnOn: (endsAt) => {
            const before = focusEnds;
            focusEnds = endsAt;
            options.onFocusWrite?.(endsAt);
            reportPage();
            // Turning focus on can be undone from the pin's mini-menu.
            options.onUndoable?.(() => {
              focusEnds = before;
              options.onFocusWrite?.(before);
              reportPage();
              options.onUndoable?.(null);
              if (current) showMain();
            });
            showMain();
          },
          onTurnOff: () => {
            focusEnds = null;
            options.onFocusWrite?.(null);
            reportPage();
            options.onUndoable?.(null);
            showMain();
          },
          onCancel: showMain,
        }}
      />,
    );
  };
  const scanCard = (status: ScanStatus): ComponentChild => (
    <CardScan
      state={{ status, focusOn: false }}
      actions={{
        onShowInPanel: onOpenPanel,
        onScanAgain: () => void scan(),
        // Stop takes the same path as the host's cancelScan.
        onStop: () => host.cancelScan(),
        onBack: showMain,
      }}
    />
  );
  const showScan = (status: ScanStatus): void => {
    options.onScanStatus?.(status);
    draw(scanCard(status), status.kind === "scanning");
  };
  const showSummary = (): void => {
    const actions = { onOpenInPanel: onOpenPanel, onBack: showMain };
    // The summary needs a scan first; the page text is the scanned blocks.
    if (counts === null) {
      draw(<CardSummary status={{ kind: "needsScan" }} actions={actions} />);
      return;
    }
    const loading = <CardSummary status={{ kind: "loading" }} actions={actions} />;
    draw(loading);
    const text = scanBlocks(doc).map((block) => block.text).join("\n");
    void requestSummary(runtime, doc.location.href, text).then((status) => {
      // The user closed the card or went back while waiting: drop the reply.
      if (current === loading) draw(<CardSummary status={status} actions={actions} />);
    });
  };
  /** Adds a joke cloud beside the card when one is due; a refused or empty joke shows nothing. */
  const showJoke = async (stillScanning: () => boolean): Promise<void> => {
    try {
      if (options.jokeSchedule === undefined || !(await options.jokeSchedule.isDue())) return;
      const reply = (await runtime.sendMessage({ type: "panel:nextJoke" })) as PanelReply;
      const next = reply && reply.ok ? (reply.data as Joke | null) : null;
      // A late joke must not land on the result card.
      if (!next || !stillScanning()) return;
      joke = (
        <JokeCloud
          text={next.text}
          onClose={() => {
            joke = null;
            paint();
          }}
        />
      );
      paint();
      await options.jokeSchedule.markShown();
    } catch {
      // No joke is fine: the scan goes on.
    }
  };
  const scan = async (): Promise<void> => {
    scanRun += 1;
    const run = scanRun;
    showScan({ kind: "scanning" });
    // A joke keeps the wait short, but never while focus mode or exam mode is on. Progress repaints the scan card, so the
    // joke stays while this scan run is the one shown.
    if (!isFocusOn(focusEnds, Date.now) && (options.jokeAllowed?.() ?? true))
      void showJoke(() => run === scanRun && scanShown);
    const status = await requestScan(runtime);
    // Stopped or replaced while waiting: the late reply changes nothing.
    if (run !== scanRun) return;
    serverDown = status.kind === "serverDown";
    pinNewCount = status.kind === "done" ? status.counts.new : null;
    if (status.kind === "done") {
      counts = status.counts;
      topGaps = status.topGaps ?? [];
      options.onScanned?.();
    }
    reportPage();
    showScan(status);
  };

  // Progress reaches the pin only: the scan card keeps its plain scanning line. Any scan on this tab counts, whether
  // the card or the panel started it: the pin follows the page's scan, not only its own. A failed chunk is no status
  // here; the scan's reply decides failed or done once all chunks are in.
  const chunkStates = new Map<number, ScanChunkState>();
  let lastProvider: string | undefined;
  let lastModel: string | undefined;
  const onProgress = (message: unknown): void => {
    if (disposed || !isScanProgressMessage(message)) return;
    if (message.state === "waiting" && message.index === 0) {
      // The first event of a new scan: drop the previous scan's chunks and provenance.
      chunkStates.clear();
      lastProvider = undefined;
      lastModel = undefined;
    }
    chunkStates.set(message.chunkId, message.state);
    // A chunk's running event carries no provider or model; the last answering chunk's do.
    if (message.provider !== undefined) lastProvider = message.provider;
    if (message.model !== undefined) lastModel = message.model;
    const progress: ScanProgress = { chunk: message.index + 1, total: message.total };
    if (lastProvider !== undefined) progress.provider = lastProvider;
    if (lastModel !== undefined) progress.model = lastModel;
    const status: ScanStatus = { kind: "scanning", progress };
    options.onScanStatus?.(status);
    // The scan card shows the same progress; repainting keeps a joke cloud beside it.
    if (scanShown) {
      current = scanCard(status);
      paint();
    }
    // A chunk event that leaves every chunk in a final state ends the scan: the pin reads done, as the reply would
    // (no counts here, so the empty kind, which the pin maps to done like a finished scan).
    if (FINAL_CHUNK_STATES.includes(message.state) && scanEnded([...chunkStates.values()], message.total)) {
      options.onScanStatus?.({ kind: "empty" });
    }
  };
  const host: CardHost = {
    element: shadowHost.host,
    shadow: shadowHost.shadow,
    open: showMain,
    isOpen: (): boolean => mainShown,
    close(): void {
      draw(null);
    },
    pageChanged(): void {
      prompt = (
        <PageChanged
          actions={{
            onAction: () => {
              prompt = null;
              void scan();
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
    scan(): void {
      void scan();
    },
    cancelScan(): void {
      scanRun += 1;
      runtime.sendMessage({ type: "panel:scanCancel" }).catch(() => undefined);
      pinNewCount = null;
      reportPage();
      showMain();
    },
    pageState: (): PageState => ({ focusOn: isFocusOn(focusEnds, Date.now), offline: serverDown }),
    setTheme,
    setFocusEnds(endsAt: number | null): void {
      if (disposed) return;
      focusEnds = endsAt;
      reportPage();
      if (mainShown) repaintMain();
    },
    anchorTo(rect: AnchorRect): void {
      if (disposed) return;
      anchor = rect;
      placeCards();
    },
    dispose(): void {
      disposed = true;
      doc.removeEventListener("keydown", onEscape);
      clearTimeout(focusExpiry);
      stopExamWatch?.();
      stopExamWatch = undefined;
      runtime.onMessage?.removeListener?.(onProgress);
      render(null, container);
      shadowHost.host.remove();
    },
  };
  runtime.onMessage?.addListener(onProgress);
  return host;
}
