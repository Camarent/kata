/**
 * Floating card, scan screen: header with the title and the close mark; the result of scanning
 * the page. Results show only in the panel while focus mode is on. Text comes from TEXT_CARD_SCAN.
 */
import { PIN_TEXT, TEXT_CARD_SCAN } from "../strings";
import type { JSX } from "preact";
import { Btn } from "../jsx/Btn";
import { CardHead } from "./cardHead";
import { emptyScanStrip, errorBanner } from "../panel/scanStrip";
import { refusalText } from "../failureMessages";
import type { PageRefusal } from "../../messages";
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
  TITLE,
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
  | { kind: "refused"; refusal: PageRefusal }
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
  /** Stops the running scan: the same path as the card host's cancelScan. */
  onStop(): void;
  onBack(): void;
  /** Closes the card: the same path as the main card's close mark. */
  onCollapse(): void;
}

/** The found-concepts line: the approved inventory text with its example numbers swapped for the counts. */
function foundLine(counts: PageCounts): string {
  const total = counts.new + counts.learning + counts.known;
  const values = [total, counts.new, counts.learning, counts.known];
  let next = 0;
  return FOUND.replace(/\d+/g, () => String(values[next++]));
}

/** The running line: with chunk n of m known it reads as the pin's scan line, else the plain scanning text. */
function scanningText(progress: ScanProgress | undefined): string {
  return progress?.chunk !== undefined && progress.total !== undefined
    ? `${PIN_TEXT.scanning} ${PIN_TEXT.chunk} ${progress.chunk} ${PIN_TEXT.of} ${progress.total}`
    : SCANNING;
}

/** The provider and model line the pin's scan menu uses, or null when neither is known. */
function scanModelText(progress: ScanProgress | undefined): string | null {
  const parts: string[] = [];
  if (progress?.provider !== undefined)
    parts.push(`${PIN_TEXT.provider}: ${progress.provider}`);
  if (progress?.model !== undefined)
    parts.push(`${PIN_TEXT.model}: ${progress.model}`);
  return parts.length > 0 ? parts.join(" ") : null;
}

/** The scan states that keep the plain status line; the empty and error strips come from scanStrip.ts. */
type LineStatus = Exclude<ScanStatus, { kind: "empty" } | { kind: "error" }>;

/** The status line of the card for each line state. */
function statusText(status: LineStatus): string {
  switch (status.kind) {
    case "scanning":
      return scanningText(status.progress);
    case "done":
      return foundLine(status.counts);
    case "refused":
      return refusalText(status.refusal);
    case "serverDown":
      return SERVER_DOWN;
  }
}

/** Mounts a DOM node built outside Preact (a strip or banner) into the card's JSX tree. */
function MountNode({ node }: { node: HTMLElement }): JSX.Element {
  return (
    <div
      ref={(host: HTMLDivElement | null) => {
        if (host !== null) host.replaceChildren(node);
      }}
    />
  );
}

/** The scan card as a Preact component. */
export function CardScan({
  state,
  actions,
}: {
  state: CardScanState;
  actions: CardScanActions;
}): JSX.Element {
  const scanning = state.status.kind === "scanning";
  const serverDown = state.status.kind === "serverDown";
  const model =
    state.status.kind === "scanning"
      ? scanModelText(state.status.progress)
      : null;
  return (
    <div class="card card-scan">
      <CardHead
        title={<span class="card-title">{TITLE}</span>}
        onClose={() => actions.onCollapse()}
      />
      {state.status.kind === "empty" ? (
        <MountNode node={emptyScanStrip(EMPTY)} />
      ) : state.status.kind === "error" ? (
        <MountNode node={errorBanner(ERROR)} />
      ) : (
        <p class={`status ${state.status.kind}`}>{statusText(state.status)}</p>
      )}
      {model !== null && <p class="scan-model">{model}</p>}
      {state.focusOn && <p class="focus-note">{FOCUS_ON}</p>}
      <Btn
        label={SHOW_IN_PANEL}
        onClick={actions.onShowInPanel}
        cls="show-in-panel"
      />
      {scanning && (
        <Btn label={PIN_TEXT.stop} onClick={actions.onStop} cls="stop" />
      )}
      {!scanning && (
        <Btn
          label={SCAN_AGAIN}
          onClick={actions.onScanAgain}
          cls="scan-again"
          disabled={serverDown}
        />
      )}
      <Btn label={BACK} onClick={actions.onBack} cls="back" />
    </div>
  );
}
