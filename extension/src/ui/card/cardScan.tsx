/**
 * Floating card, scan screen: the result of scanning the page. Results show only in the
 * panel while focus mode is on. Text comes from TEXT_CARD_SCAN.
 */
import { TEXT_CARD_SCAN } from "../strings";
import type { JSX } from "preact";
import { Btn } from "../jsx/Btn";
import type { PageCounts } from "./cardMain";

const [
  SCANNING,
  FOUND, // template: example numbers are replaced by the counts in foundLine
  EMPTY,
  ERROR,
  SHOW_IN_PANEL,
  SCAN_AGAIN,
  BACK,
  FOCUS_ON,
  SERVER_DOWN,
] = TEXT_CARD_SCAN;

/** Progress of the running scan: the chunk number (1-based) of its total, and the provider and model that run it. */
export interface ScanProgress {
  chunk?: number;
  total?: number;
  provider?: string;
  model?: string;
}

/** Where the scan stands. */
export type ScanStatus =
  | { kind: "scanning"; progress?: ScanProgress }
  | { kind: "done"; counts: PageCounts }
  | { kind: "empty" }
  | { kind: "error" }
  | { kind: "serverDown" };

/** What the scan card shows. */
export interface CardScanState {
  status: ScanStatus;
  focusOn: boolean;
}

/** Callbacks of the scan card. */
export interface CardScanActions {
  onShowInPanel(): void;
  onScanAgain(): void;
  onBack(): void;
}

/** The found-concepts line: the approved inventory text with its example numbers swapped for the counts. */
function foundLine(counts: PageCounts): string {
  const total = counts.new + counts.learning + counts.known;
  const values = [total, counts.new, counts.learning, counts.known];
  let next = 0;
  return FOUND.replace(/\d+/g, () => String(values[next++]));
}

/** The status line of the card for each scan state. */
function statusText(status: ScanStatus): string {
  switch (status.kind) {
    case "scanning":
      return SCANNING;
    case "done":
      return foundLine(status.counts);
    case "empty":
      return EMPTY;
    case "error":
      return ERROR;
    case "serverDown":
      return SERVER_DOWN;
  }
}

/** The scan card as a Preact component. */
export function CardScan({ state, actions }: { state: CardScanState; actions: CardScanActions }): JSX.Element {
  const scanning = state.status.kind === "scanning";
  const serverDown = state.status.kind === "serverDown";
  return (
    <div class="card card-scan">
      <p class={`status ${state.status.kind}`}>{statusText(state.status)}</p>
      {state.focusOn && <p class="focus-note">{FOCUS_ON}</p>}
      <Btn label={SHOW_IN_PANEL} onClick={actions.onShowInPanel} cls="show-in-panel" />
      {!scanning && <Btn label={SCAN_AGAIN} onClick={actions.onScanAgain} cls="scan-again" disabled={serverDown} />}
      <Btn label={BACK} onClick={actions.onBack} cls="back" />
    </div>
  );
}
