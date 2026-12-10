/**
 * The pin as a Preact component: the mascot button, the mini-menu and the collapsed icon button.
 * `mountPin` in pin.tsx owns the state and the handlers and draws this view on each change.
 */
import type { JSX } from "preact";
import { EXAM_MODE_TEXT, PIN_TEXT, TEXT_PIN, TEXT_PIN_COLLAPSED } from "../strings";
import type { PinPosition } from "./pinPosition";
import { MascotIcon } from "./mascot";

const [MASCOT_LABEL, , COLLAPSE_LABEL, , , , UNDO_LABEL, NOTHING_TO_UNDO_LABEL] = TEXT_PIN;
/** Float menu scan strings, read by key from PIN_TEXT. */
const {
  scan: SCAN_LABEL,
  stop: STOP_LABEL,
  idle: IDLE_LABEL,
  scanning: SCANNING_LABEL,
  chunk: CHUNK_LABEL,
  of: OF_LABEL,
  done: DONE_LABEL,
  failed: FAILED_LABEL,
  provider: PROVIDER_LABEL,
  model: MODEL_LABEL,
  newCount: NEW_COUNT_LABEL,
  focus: FOCUS_LABEL,
  offline: OFFLINE_LABEL,
  drag: DRAG_LABEL,
} = PIN_TEXT;
/** The bar's count alerts from this many new concepts up; below it the bar shows the plain name. */
export const NEW_ALERT_MIN = 3;
const [OPEN_COLLAPSED_LABEL] = TEXT_PIN_COLLAPSED;
/** Drag grip glyph: a 2 by 3 dot grid, two columns. The grip's title carries the label. */
const GRIP_GLYPH = "⠿";
/** Collapse glyph; the label is on the button as aria-label and title. */
const COLLAPSE_GLYPH = "−";
/** Exam-mode dot: a small filled circle at the pin's corner, shown only while exam mode is on. */
const EXAM_DOT_STYLE =
  "position:absolute;top:0;right:0;width:8px;height:8px;border-radius:50%;background:#d33;pointer-events:none;";

/** Scan state the float menu shows. Chunk numbers and provider/model are shown only when given. */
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
  menuOpen: boolean;
  /** Label of the last action Undo reverts; null when there is nothing to undo. */
  lastAction: string | null;
  examOn: boolean;
  position: PinPosition | null;
  scan: ScanState;
  page: PinPage;
  /** The open menu sits below the pin: there is no room above it in the viewport. */
  menuBelow: boolean;
  /** The open menu aligns to the pin's left edge: there is no room left of its right edge. */
  menuAlignLeft: boolean;
}

/** Handlers the pin view calls. */
export interface PinViewHandlers {
  onMascot(): void;
  onCollapse(): void;
  onExpand(): void;
  onUndo(): void;
  onScan(): void;
  onStop(): void;
  onExamToggle(): void;
  onGripDown(event: PointerEvent): void;
}

/** The scan line of the mini-menu: the state text, with chunk n of m when both are known. */
function scanText(scan: ScanState): string {
  switch (scan.status) {
    case "idle":
      return IDLE_LABEL;
    case "running":
      return scan.chunk !== undefined && scan.total !== undefined
        ? `${SCANNING_LABEL} ${CHUNK_LABEL} ${scan.chunk} ${OF_LABEL} ${scan.total}`
        : SCANNING_LABEL;
    case "done":
      return DONE_LABEL;
    case "failed":
      return FAILED_LABEL;
    default: {
      const _never: never = scan.status;
      throw new Error(`Unknown scan status: ${String(_never)}`);
    }
  }
}

/** The provider and model line, or null when neither is known. */
function scanModelText(scan: ScanState): string | null {
  const parts: string[] = [];
  if (scan.provider !== undefined) parts.push(`${PROVIDER_LABEL}: ${scan.provider}`);
  if (scan.model !== undefined) parts.push(`${MODEL_LABEL}: ${scan.model}`);
  return parts.length > 0 ? parts.join(" ") : null;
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

/** The pin's root class: the menu side modifiers flip the open menu away from a viewport edge. */
function floatClass(state: PinViewState): string {
  const sides = [state.menuBelow && "menu-below", state.menuAlignLeft && "menu-align-left"].filter(Boolean);
  return ["kata-float", ...sides].join(" ");
}

/** The pin as a Preact component. */
export function PinView({ state, on }: { state: PinViewState; on: PinViewHandlers }): JSX.Element {
  const mascotTip = state.examOn ? EXAM_MODE_TEXT.pinTooltip : MASCOT_LABEL;
  const collapsedTip = state.examOn ? EXAM_MODE_TEXT.pinTooltip : OPEN_COLLAPSED_LABEL;
  const modelLine = scanModelText(state.scan);
  const count = pinCount(state.page);
  const style = state.position
    ? { left: `${state.position.x}px`, top: `${state.position.y}px`, right: "auto", bottom: "auto" }
    : undefined;
  return (
    <div class={floatClass(state)} data-screen={state.collapsed ? "pin-collapsed" : "pin"} style={style}>
      <div class="pinwrap" hidden={state.collapsed}>
        <span class="drag" aria-hidden="true" title={DRAG_LABEL} onPointerDown={on.onGripDown}>
          {GRIP_GLYPH}
        </span>
        <button
          type="button"
          class={count.alert ? "pinbtn alert" : "pinbtn"}
          title={mascotTip}
          aria-label={mascotTip}
          aria-haspopup="menu"
          onClick={() => on.onMascot()}
        >
          <MascotIcon />
        </button>
        <span class="pincount">{count.text}</span>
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
      <div class="kata-popover" hidden={!state.menuOpen}>
        <div class="pin-menu" role="menu">
          {state.lastAction !== null && <p class="menu-note">{state.lastAction}</p>}
          <button
            type="button"
            class="menu-undo"
            disabled={state.lastAction === null}
            title={state.lastAction === null ? NOTHING_TO_UNDO_LABEL : `${UNDO_LABEL}: ${state.lastAction}`}
            onClick={() => on.onUndo()}
          >
            {UNDO_LABEL}
          </button>
          <button type="button" class="menu-exam-mode" onClick={() => on.onExamToggle()}>
            {EXAM_MODE_TEXT.pinMenu}
          </button>
          <div class="pin-scan" data-scan={state.scan.status}>
            <span class="scan-status" role="status">
              {scanText(state.scan)}
            </span>
            {modelLine && <span class="scan-model">{modelLine}</span>}
            <button type="button" class="menu-scan" hidden={state.scan.status !== "idle"} onClick={() => on.onScan()}>
              {SCAN_LABEL}
            </button>
            <button
              type="button"
              class="menu-stop"
              hidden={state.scan.status !== "running"}
              onClick={() => on.onStop()}
            >
              {STOP_LABEL}
            </button>
          </div>
        </div>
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
      </div>
      {state.examOn && <span class="pin-exam-dot" style={EXAM_DOT_STYLE} />}
    </div>
  );
}
