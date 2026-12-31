import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { PanelHandlers } from "../../types";
import { mountPreact } from "../jsx/mount";
import {
  EXAM_MODE_TEXT,
  INLINE_PENDING_COPY,
  SCAN_RESULTS_TEXT,
  TEXT_CONN_CHECKING,
  TEXT_CONN_DETAIL,
  TEXT_FOCUS_CONFIRM,
} from "../strings";
import type { MonthUse } from "../../monthUse";
import { ExamModeSwitch } from "./examModeSwitch";

const [CONNECTED, SERVER_DOWN, RETRY_NOW, SHOW_UNSYNCED, SCAN_OFF] = TEXT_CONN_DETAIL;

/** The header menu's name in words; not in the screen inventory yet, so it is kept here. */
const MENU_LABEL = "Menu";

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

/** The dot's shape class: up is a filled dot, down a ring, checking a dashed ring, so colour is not the only sign. */
type IndicatorShape = "up" | "down" | "checking";

function indicatorShape(link: ConnectionDetailProps | undefined): IndicatorShape {
  if (link === undefined) return "checking";
  return link.serverUp ? "up" : "down";
}

/**
 * Open state of the header menu, owned by the panel and passed to renderConnection. Each draw mounts a new host,
 * so the open menu survives a redraw only because the panel passes the same object again.
 */
export interface HeaderMenuState {
  open: boolean;
}

/**
 * The one menu button of the header: its name says whether Focus mode or Exam mode is on, and the menu holds
 * both toggles. The items stay in the DOM when closed (hidden), so a redraw or a test finds the same controls.
 */
function HeaderMenu({
  focus,
  exam,
  menu,
}: {
  focus: FocusToggle | undefined;
  exam: ExamToggle | undefined;
  menu: HeaderMenuState;
}): JSX.Element {
  const [open, setOpen] = useState(menu.open);
  const setMenu = (next: boolean): void => {
    menu.open = next;
    setOpen(next);
  };
  const onWords = [
    ...(focus?.on === true ? [`${TEXT_FOCUS_CONFIRM[0]} on`] : []),
    ...(exam?.on === true ? [`${EXAM_MODE_TEXT.switchLabel} on`] : []),
  ];
  return (
    <div
      class="header-menu"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        setMenu(false);
        // The focused item hides with the menu, so focus goes back to the menu button.
        event.currentTarget.querySelector<HTMLElement>(".header-menu-toggle")?.focus();
      }}
    >
      <wa-button
        type="button"
        class="header-menu-toggle"
        aria-expanded={open ? "true" : "false"}
        onClick={() => setMenu(!open)}
      >
        {[MENU_LABEL, ...onWords].join(", ")}
      </wa-button>
      <div class="header-menu-items" hidden={!open}>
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
      </div>
    </div>
  );
}

/** Header block: the connection dot, the month use, the one menu for Focus mode and exam mode, and the Settings button. */
function ConnectionHead({
  link,
  monthUse,
  onSettings,
  focus,
  exam,
  onSettingsHome,
  menu,
}: {
  link: ConnectionDetailProps | undefined;
  monthUse: MonthUse | undefined;
  onSettings: () => void;
  focus: FocusToggle | undefined;
  exam: ExamToggle | undefined;
  onSettingsHome: boolean;
  menu: HeaderMenuState;
}): JSX.Element {
  const label = indicatorText(link);
  return (
    <div class="panel-head connection">
      <span class="connind" role="img" aria-label={label} title={label}>
        <span class={`dot ${indicatorShape(link)}`} />
      </span>
      {monthUse !== undefined && <MonthUseLine use={monthUse} />}
      {(focus !== undefined || exam !== undefined) && <HeaderMenu focus={focus} exam={exam} menu={menu} />}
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
 * Compact panel header: the connection dot, the one header menu holding the Focus mode toggle (when focus is given)
 * and the exam mode switch (when exam is given), and the Settings button. The server URL,
 * Change server and Disconnect live on the Settings connection page.
 * onSettingsHome marks the Settings button as the current page: the settings home is what it opens.
 * menu holds the header menu's open state: the panel passes the same object on each redraw to keep the menu open.
 */
export function renderConnection(
  link: ConnectionDetailProps | undefined,
  onSettings: () => void,
  focus?: FocusToggle,
  exam?: ExamToggle,
  onSettingsHome = false,
  monthUse?: MonthUse,
  menu: HeaderMenuState = { open: false },
): HTMLElement {
  return mountPreact(ConnectionHead, { link, monthUse, onSettings, focus, exam, onSettingsHome, menu });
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
