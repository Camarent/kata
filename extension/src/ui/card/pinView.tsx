/**
 * The pin as a Preact component: the bar (grip, mascot, Undo, count, connection dot, collapse cross)
 * and the collapsed icon button. `mountPin` in pin.tsx owns the state and the handlers and draws this view on each change.
 */
import type { JSX } from "preact";
import { EXAM_MODE_TEXT, PIN_TEXT, TEXT_PIN, TEXT_PIN_COLLAPSED } from "../strings";
import type { PinPosition } from "./pinPosition";
import { MascotIcon } from "./mascot";

const [MASCOT_LABEL, , COLLAPSE_LABEL, , , , UNDO_LABEL, NOTHING_TO_UNDO_LABEL] = TEXT_PIN;
/** Bar strings, read by key from PIN_TEXT. */
const {
  newCount: NEW_COUNT_LABEL,
  focus: FOCUS_LABEL,
  offline: OFFLINE_LABEL,
  connected: CONNECTED_LABEL,
  drag: DRAG_LABEL,
} = PIN_TEXT;
/** The bar's count alerts from this many new concepts up; below it the bar shows the plain name. */
const NEW_ALERT_MIN = 3;
const [OPEN_COLLAPSED_LABEL] = TEXT_PIN_COLLAPSED;
/** Drag grip glyph: a 2 by 3 dot grid, two columns. The grip's title carries the label. */
const GRIP_GLYPH = "⠿";
/** Undo glyph: an anticlockwise arrow. The button's title and aria-label carry the label. */
const UNDO_GLYPH = "↶";
/** Close glyph of the bar's cross; the label is on the button as aria-label and title. */
const COLLAPSE_GLYPH = "✕";
/** Exam-mode dot: a small filled circle at the pin's corner, shown only while exam mode is on. */
const EXAM_DOT_STYLE =
  "position:absolute;top:0;right:0;width:8px;height:8px;border-radius:50%;background:#d33;pointer-events:none;";

/** Scan state of the last scan. The bar draws no scan text (the card shows the scan), but the root's data-scan exposes it. */
export interface ScanState {
  status: "idle" | "running" | "done" | "failed";
  chunk?: number;
  total?: number;
  provider?: string;
  model?: string;
}

/** Page facts the bar shows: new concepts of the last scan (null before one), focus mode, and the core unreachable. */
export interface PinPage {
  newCount: number | null;
  focusOn: boolean;
  serverDown: boolean;
}

/** What the pin view shows; the controller in `mountPin` owns it and draws again on each change. */
export interface PinViewState {
  collapsed: boolean;
  /** Label of the last action Undo reverts; null when there is nothing to undo. */
  lastAction: string | null;
  examOn: boolean;
  position: PinPosition | null;
  scan: ScanState;
  page: PinPage;
}

/** Handlers the pin view calls. */
export interface PinViewHandlers {
  onMascot(): void;
  onCollapse(): void;
  onExpand(): void;
  onUndo(): void;
  onGripDown(event: PointerEvent): void;
}

/**
 * The bar's count text and whether the mascot alerts. Server down wins, then focus mode; the alert
 * shows only in the "N new" case. The sample "12 new" in TEXT_PIN sets the wording; N replaces its number.
 */
function pinCount(page: PinPage): { text: string; alert: boolean } {
  if (page.serverDown) return { text: OFFLINE_LABEL, alert: false };
  if (page.focusOn) return { text: FOCUS_LABEL, alert: false };
  if (page.newCount !== null && page.newCount >= NEW_ALERT_MIN) {
    return { text: NEW_COUNT_LABEL.replace(/^\d+/, String(page.newCount)), alert: true };
  }
  return { text: MASCOT_LABEL, alert: false };
}

/** The pin as a Preact component. */
export function PinView({ state, on }: { state: PinViewState; on: PinViewHandlers }): JSX.Element {
  const mascotTip = state.examOn ? EXAM_MODE_TEXT.pinTooltip : MASCOT_LABEL;
  const collapsedTip = state.examOn ? EXAM_MODE_TEXT.pinTooltip : OPEN_COLLAPSED_LABEL;
  const count = pinCount(state.page);
  const undoTip = state.lastAction === null ? NOTHING_TO_UNDO_LABEL : `${UNDO_LABEL}: ${state.lastAction}`;
  const connTip = state.page.serverDown ? OFFLINE_LABEL : CONNECTED_LABEL;
  const style = state.position
    ? { left: `${state.position.x}px`, top: `${state.position.y}px`, right: "auto", bottom: "auto" }
    : undefined;
  return (
    <div
      class="kata-float"
      data-screen={state.collapsed ? "pin-collapsed" : "pin"}
      data-scan={state.scan.status}
      style={style}
    >
      <div class="pinwrap" hidden={state.collapsed}>
        <span class="drag" aria-hidden="true" title={DRAG_LABEL} onPointerDown={on.onGripDown}>
          {GRIP_GLYPH}
        </span>
        <button
          type="button"
          class={count.alert ? "pinbtn alert" : "pinbtn"}
          title={mascotTip}
          aria-label={mascotTip}
          onClick={() => on.onMascot()}
        >
          <MascotIcon />
        </button>
        <button
          type="button"
          class="pin-undo"
          disabled={state.lastAction === null}
          title={undoTip}
          aria-label={undoTip}
          onClick={() => on.onUndo()}
        >
          {UNDO_GLYPH}
        </button>
        <span class="pincount">{count.text}</span>
        <span class={state.page.serverDown ? "pin-conn down" : "pin-conn"} role="img" aria-label={connTip} />
        <button
          type="button"
          class="x"
          title={COLLAPSE_LABEL}
          aria-label={COLLAPSE_LABEL}
          onClick={() => on.onCollapse()}
        >
          {COLLAPSE_GLYPH}
        </button>
      </div>
      <div class="pinhandle" hidden={!state.collapsed}>
        <span class="drag" aria-hidden="true" title={DRAG_LABEL} onPointerDown={on.onGripDown}>
          {GRIP_GLYPH}
        </span>
        <button
          type="button"
          class="pinbtn"
          title={collapsedTip}
          aria-label={collapsedTip}
          onClick={() => on.onExpand()}
        >
          <MascotIcon />
        </button>
        {state.lastAction !== null && (
          <button
            type="button"
            class="pin-undo"
            title={undoTip}
            aria-label={undoTip}
            onClick={() => on.onUndo()}
          >
            {UNDO_GLYPH}
          </button>
        )}
      </div>
      {state.examOn && <span class="pin-exam-dot" style={EXAM_DOT_STYLE} />}
    </div>
  );
}
