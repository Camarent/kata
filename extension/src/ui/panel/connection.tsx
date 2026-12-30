import type { JSX } from "preact";
import type { PanelHandlers } from "../../types";
import { mountPreact } from "../jsx/mount";
import { INLINE_PENDING_COPY, SCAN_RESULTS_TEXT, TEXT_CONN_CHECKING, TEXT_CONN_DETAIL, TEXT_FOCUS_CONFIRM } from "../strings";
import type { MonthUse } from "../../monthUse";
import { ExamModeSwitch } from "./examModeSwitch";

const [CONNECTED, SERVER_DOWN, RETRY_NOW, SHOW_UNSYNCED, SCAN_OFF] = TEXT_CONN_DETAIL;

/** Link state of the connection screen: whether the server answers and how many marks wait to sync. */
export interface ConnectionDetailProps {
  serverUp: boolean;
  unsynced: number;
}

/**
 * Connection label of the header indicator: Connected or Server down (with the unsynced count when marks wait),
 * decided by the link state alone. No link state yet (undefined) shows the neutral Checking label, never Connected.
 */
function indicatorText(link: ConnectionDetailProps | undefined): string {
  if (link === undefined) return TEXT_CONN_CHECKING;
  if (link.serverUp) return CONNECTED;
  if (link.unsynced > 0) return INLINE_PENDING_COPY.serverDownUnsynced.replace("{n}", String(link.unsynced));
  return SERVER_DOWN;
}

/** The month use in the header. Over the limit the line also says so in words, so colour is not the only sign. */
function MonthUseLine({ use }: { use: MonthUse }): JSX.Element {
  return (
    <span class={use.over ? "month-use over" : "month-use"}>
      {use.line}
      {use.over && use.limitUsd !== null ? `, over your limit of $${use.limitUsd}` : ""}
    </span>
  );
}

/** Focus mode of the header: whether it is on, and the toggle that turns it on or off. */
interface FocusToggle {
  on: boolean;
  onToggle: () => void;
}

/** Exam mode of the header: whether it is on, and the toggle that switches it. */
interface ExamToggle {
  on: boolean;
  onToggle: (next: boolean) => void;
}

/** Header block: the one connection status, the month use, the Focus mode button, the exam mode switch and the Settings button. */
function ConnectionHead({
  link,
  monthUse,
  onSettings,
  focus,
  exam,
  onSettingsHome,
}: {
  link: ConnectionDetailProps | undefined;
  monthUse: MonthUse | undefined;
  onSettings: () => void;
  focus: FocusToggle | undefined;
  exam: ExamToggle | undefined;
  onSettingsHome: boolean;
}): JSX.Element {
  return (
    <div class="panel-head connection">
      <span class="connind">{indicatorText(link)}</span>
      {monthUse !== undefined && <MonthUseLine use={monthUse} />}
      {focus !== undefined && (
        <wa-button
          type="button"
          class="focus-toggle"
          aria-pressed={focus.on ? "true" : "false"}
          onClick={() => focus.onToggle()}
        >
          {TEXT_FOCUS_CONFIRM[0]}
        </wa-button>
      )}
      {exam !== undefined && <ExamModeSwitch on={exam.on} onToggle={exam.onToggle} />}
      <wa-button
        type="button"
        class="open-settings"
        aria-current={onSettingsHome ? "page" : undefined}
        onClick={() => onSettings()}
      >
        {SCAN_RESULTS_TEXT.settings}
      </wa-button>
    </div>
  );
}

/**
 * Compact panel header: the connection indicator, the Focus mode button (when focus is given), the exam mode
 * switch (when exam is given) and the Settings button. The server URL,
 * Change server and Disconnect live on the Settings connection page.
 * onSettingsHome marks the Settings button as the current page: the settings home is what it opens.
 */
export function renderConnection(
  link: ConnectionDetailProps | undefined,
  onSettings: () => void,
  focus?: FocusToggle,
  exam?: ExamToggle,
  onSettingsHome = false,
  monthUse?: MonthUse,
): HTMLElement {
  return mountPreact(ConnectionHead, { link, monthUse, onSettings, focus, exam, onSettingsHome });
}

type ConnectionDetailViewProps = ConnectionDetailProps & { handlers: PanelHandlers };

/** Connection detail body: the off-note while the server is down, and the Retry and Show buttons. */
function ConnectionDetailView({ serverUp, unsynced, handlers }: ConnectionDetailViewProps): JSX.Element {
  return (
    <div class="conn-detail">
      {!serverUp && <p class="conn-note">{SCAN_OFF}</p>}
      {!serverUp && handlers.onRetry !== undefined && (
        <wa-button type="button" class="btn retry-now" onClick={() => void handlers.onRetry?.()}>
          {RETRY_NOW}
        </wa-button>
      )}
      {unsynced > 0 && handlers.onShowQueue !== undefined && (
        <wa-button type="button" class="btn show-queue" onClick={() => void handlers.onShowQueue?.()}>
          {SHOW_UNSYNCED}
        </wa-button>
      )}
    </div>
  );
}

/**
 * Connection detail: "Connected" or "Server down" (with "Server down, n not synced" when marks wait).
 * Server down adds the note that Scan, Quiz and Generate course are off, and Retry now. Show unsynced
 * marks appears when marks wait. Retry now and Show unsynced marks are hidden when their handler is absent.
 */
export function renderConnectionDetail(props: ConnectionDetailProps, handlers: PanelHandlers): HTMLElement {
  return mountPreact(ConnectionDetailView, { serverUp: props.serverUp, unsynced: props.unsynced, handlers });
}
