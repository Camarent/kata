import type { ComponentChild } from "preact";
import type { PageCounts } from "./ui/card/cardMain";
import { CardScan, type ScanStatus } from "./ui/card/cardScan";
import { CardSummary } from "./ui/card/cardSummary";
import { isFocusOn } from "./ui/card/focus";
import { JokeCloud } from "./ui/card/jokeCloud";
import {
  requestScan,
  requestStoredScan,
  requestSummary,
  type RequestRuntime,
} from "./cardRequests";
import type { StudyConceptMatch } from "./studyConceptId";
import type { Joke } from "./coreClientTypes";
import type { PanelReply } from "./messages";
import { scanBlocks } from "./scanner";
import type { JokeSchedule } from "./settingsStore";

/** The scan request types a card scan sends: the whole page, or the changed parts only. */
type ScanRequestType = "panel:scanConcepts" | "panel:scanChangedParts";

/** What the scan run needs from the card host: shared state as getters, screen changes as callbacks. */
export interface ScanRunDeps {
  runtime: RequestRuntime;
  doc: Document;
  getFocusEnds(): number | null;
  isScanShown(): boolean;
  isCurrent(card: ComponentChild): boolean;
  reportPage(): void;
  draw(card: ComponentChild, scan?: boolean): void;
  showMain(): void;
  /** Closes the card (the main card's cross path); the summary cross uses it. */
  collapse?(): void;
  onCollapse?(): void;
  setJoke(joke: ComponentChild): void;
  paint(): void;
  onOpenPanel(): void;
  onScanned?(): void;
  onScanStatus?(status: ScanStatus): void;
  jokeAllowed?(): boolean;
  /** Exam mode is on: a done scan then matches no study concept. Absent: exam mode is off. */
  examOn?(): boolean;
  jokeSchedule?: JokeSchedule;
}

/** The scan state of the card host and the actions that change it. */
interface ScanRun {
  /** Runs a scan: the whole page, or only its changed parts when the prompt asks. */
  scan(type?: ScanRequestType): Promise<void>;
  cancelScan(): void;
  showSummary(): Promise<void>;
  /** The scan card for a status; the host repaints with it on progress events. */
  scanCard(status: ScanStatus): ComponentChild;
  counts(): PageCounts | null;
  /** Asks the background whether the page has a stored scan; the answer is kept for storedScan. Null when the lookup failed. */
  checkStored(): Promise<boolean | null>;
  /** Whether the last checkStored found a stored scan of the page. */
  storedScan(): boolean;
  topGaps(): string[];
  /** The study concept of the page the last done scan matched; null before a scan, while matching, or after a page change. */
  studyMatch(): StudyConceptMatch | null;
  /** Drops the study match: a page change ends the match of the page it was made for. */
  dropStudyMatch(): void;
  pinNewCount(): number | null;
  serverDown(): boolean;
}

/**
 * Owns the scan runs of the card: the result state (counts, top gaps, pin count, server down), the scan and
 * cancel actions, the summary screen and the joke cloud shown beside a running scan.
 */
export function createScanRun(deps: ScanRunDeps): ScanRun {
  let counts: PageCounts | null = null;
  /** Labels of the new concepts of the last done scan, shown as the card's top gaps. Kept like counts: a page change or a stopped scan does not clear them. */
  let topGaps: string[] = [];
  let studyMatch: StudyConceptMatch | null = null;
  /** New concepts the pin shows: from the current scan only, null after an empty, failed or stopped scan. */
  let pinNewCount: number | null = null;
  let serverDown = false;
  /** Whether the page has a stored scan, as the last lookup found it; the main card hides its no-scan line then. */
  let stored = false;
  /** Counts started scans; a scan whose number is no longer the latest was stopped or replaced. */
  let scanRun = 0;

  const scanCard = (status: ScanStatus): ComponentChild => (
    <CardScan
      state={{ status, focusOn: false }}
      actions={{
        onShowInPanel: deps.onOpenPanel,
        onScanAgain: () => void scan(),
        // Stop takes the same path as the host's cancelScan.
        onStop: () => cancelScan(),
        onBack: deps.showMain,
        onCollapse: deps.onCollapse ?? deps.showMain,
      }}
    />
  );
  const showScan = (status: ScanStatus): void => {
    deps.onScanStatus?.(status);
    deps.draw(scanCard(status), status.kind === "scanning");
  };
  const checkStored = async (): Promise<boolean | null> => {
    const found = await requestStoredScan(deps.runtime, deps.doc.location.href);
    stored = found === true;
    return found;
  };
  const showSummary = async (): Promise<void> => {
    const actions = {
      onOpenInPanel: deps.onOpenPanel,
      onBack: deps.showMain,
      onCollapse: deps.collapse ?? deps.showMain,
    };
    // The loading card shows at once, so the press gives feedback while the lookup runs.
    const loading = (
      <CardSummary status={{ kind: "loading" }} actions={actions} />
    );
    deps.draw(loading);
    // The summary needs a scan first, the card's own or a stored one of the page; the page text is the scanned blocks.
    if (counts === null) {
      const found = await checkStored();
      // The user moved to another card while the lookup ran: keep that card.
      if (!deps.isCurrent(loading)) return;
      if (found === null) {
        deps.draw(<CardSummary status={{ kind: "error" }} actions={actions} />);
        return;
      }
      if (!found) {
        deps.draw(
          <CardSummary status={{ kind: "needsScan" }} actions={actions} />,
        );
        return;
      }
    }
    const text = scanBlocks(deps.doc)
      .map((block) => block.text)
      .join("\n");
    void requestSummary(deps.runtime, deps.doc.location.href, text).then(
      (status) => {
        // The user closed the card or went back while waiting: drop the reply.
        if (deps.isCurrent(loading))
          deps.draw(<CardSummary status={status} actions={actions} />);
      },
    );
  };
  /** Adds a joke cloud beside the card when one is due; a refused or empty joke shows nothing. */
  const showJoke = async (stillScanning: () => boolean): Promise<void> => {
    try {
      if (deps.jokeSchedule === undefined || !(await deps.jokeSchedule.isDue()))
        return;
      const reply = (await deps.runtime.sendMessage({
        type: "panel:nextJoke",
      })) as PanelReply;
      const next = reply && reply.ok ? (reply.data as Joke | null) : null;
      // A late joke must not land on the result card.
      if (!next || !stillScanning()) return;
      deps.setJoke(
        <JokeCloud
          text={next.text}
          onClose={() => {
            deps.setJoke(null);
            deps.paint();
          }}
        />,
      );
      deps.paint();
      await deps.jokeSchedule.markShown();
    } catch {
      // No joke is fine: the scan goes on.
    }
  };
  const scan = async (type: ScanRequestType = "panel:scanConcepts"): Promise<void> => {
    scanRun += 1;
    const run = scanRun;
    showScan({ kind: "scanning" });
    studyMatch = null;
    // A joke keeps the wait short, but never while focus mode or exam mode is on. Progress repaints the scan card, so the
    // joke stays while this scan run is the one shown.
    if (
      !isFocusOn(deps.getFocusEnds(), Date.now) &&
      (deps.jokeAllowed?.() ?? true)
    )
      void showJoke(() => run === scanRun && deps.isScanShown());
    const status = await requestScan(deps.runtime, type);
    // Stopped or replaced while waiting: the late reply changes nothing.
    if (run !== scanRun) return;
    // Stopped in the panel: the card goes back to its start state.
    if (status.kind === "cancelled") {
      pinNewCount = null;
      deps.reportPage();
      deps.showMain();
      return;
    }
    serverDown = status.kind === "serverDown";
    pinNewCount = status.kind === "done" ? status.counts.new : null;
    if (status.kind === "done") {
      studyMatch =
        deps.examOn?.() === true ? { status: "none" } : (status.studyMatch ?? null);
      counts = status.counts;
      topGaps = status.topGaps ?? [];
      deps.onScanned?.();
    }
    deps.reportPage();
    showScan(status);
  };
  const cancelScan = (): void => {
    scanRun += 1;
    deps.runtime
      .sendMessage({ type: "panel:scanCancel" })
      .catch(() => undefined);
    pinNewCount = null;
    studyMatch = null;
    deps.reportPage();
    deps.showMain();
  };

  return {
    scan,
    cancelScan,
    showSummary,
    scanCard,
    counts: () => counts,
    checkStored,
    storedScan: () => stored,
    topGaps: () => topGaps,
    studyMatch: () => studyMatch,
    dropStudyMatch: () => {
      studyMatch = null;
    },
    pinNewCount: () => pinNewCount,
    serverDown: () => serverDown,
  };
}
