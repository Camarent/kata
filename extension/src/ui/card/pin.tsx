/**
 * Floating pin: the mascot button opens a mini-menu with one Undo. The pin drags to a stored
 * spot, collapses to a small icon button and expands again. Esc closes the menu.
 * Screens: "pin" when expanded, "pin-collapsed" when collapsed. The pin is a Preact component
 * mounted into the parent (the card shadow root); each state change draws it again.
 */
import { render, type JSX } from "preact";
import { EXAM_MODE_TEXT, TEXT_PIN, TEXT_PIN_COLLAPSED } from "../strings";
import { contentExamMode, toggleExamMode } from "../../examModeContent";
import { type PinPosition, type PinPositionStore, clampPinPosition } from "./pinPosition";

const [MASCOT_LABEL, , COLLAPSE_LABEL, , , , UNDO_LABEL, NOTHING_TO_UNDO_LABEL] = TEXT_PIN;
const [OPEN_COLLAPSED_LABEL] = TEXT_PIN_COLLAPSED;
/** Drag grip glyph; decorative, so it carries no label. */
const GRIP_GLYPH = "⋮";
/** Collapse glyph; the label is on the button as aria-label and title. */
const COLLAPSE_GLYPH = "−";
/** Exam-mode dot: a small filled circle at the pin's corner, shown only while exam mode is on. */
const EXAM_DOT_STYLE = "position:absolute;top:0;right:0;width:8px;height:8px;border-radius:50%;background:#d33;pointer-events:none;";

/** Undo state and action the mini-menu calls. */
export interface PinActions {
  canUndo(): boolean;
  onUndo(): void;
}

export interface Pin {
  /** Root element of the pin; attached to the parent given to mountPin. */
  readonly element: HTMLElement;
  readonly collapsed: boolean;
  /** True while the mini-menu is open. */
  readonly menuOpen: boolean;
  /** Shows the small icon button; an open mini-menu closes with it. No-op when already collapsed. */
  collapse(): void;
  /** Shows the full pin again. No-op when already expanded. */
  expand(): void;
  /** Closes the menu, removes the listeners and the element. */
  dispose(): void;
}

/** What the pin view shows; the controller in `mountPin` owns it and draws again on each change. */
interface PinViewState {
  collapsed: boolean;
  menuOpen: boolean;
  canUndo: boolean;
  examOn: boolean;
  position: PinPosition | null;
}

/** Handlers the pin view calls. */
interface PinViewHandlers {
  onMascot(): void;
  onCollapse(): void;
  onExpand(): void;
  onUndo(): void;
  onExamToggle(): void;
  onGripDown(event: PointerEvent): void;
}

/** Mascot icon inside each pin button: an empty button shows the user nothing. */
function MascotIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="10" fill="currentColor" />
      <circle cx="9" cy="10" r="1.6" fill="var(--color-bg)" />
      <circle cx="15" cy="10" r="1.6" fill="var(--color-bg)" />
      <path d="M8 15 Q12 18 16 15" fill="none" stroke="var(--color-bg)" stroke-width="1.6" stroke-linecap="round" />
    </svg>
  );
}

/** The pin as a Preact component. */
function PinView({ state, on }: { state: PinViewState; on: PinViewHandlers }): JSX.Element {
  const mascotTip = state.examOn ? EXAM_MODE_TEXT.pinTooltip : MASCOT_LABEL;
  const collapsedTip = state.examOn ? EXAM_MODE_TEXT.pinTooltip : OPEN_COLLAPSED_LABEL;
  const style = state.position
    ? { left: `${state.position.x}px`, top: `${state.position.y}px`, right: "auto", bottom: "auto" }
    : undefined;
  return (
    <div class="kata-float" data-screen={state.collapsed ? "pin-collapsed" : "pin"} style={style}>
      <div class="pinwrap" hidden={state.collapsed}>
        <span class="drag" aria-hidden="true" onPointerDown={on.onGripDown}>
          {GRIP_GLYPH}
        </span>
        <button
          type="button"
          class="pinbtn"
          title={mascotTip}
          aria-label={mascotTip}
          aria-haspopup="menu"
          onClick={() => on.onMascot()}
        >
          <MascotIcon />
        </button>
        <button type="button" class="x" title={COLLAPSE_LABEL} aria-label={COLLAPSE_LABEL} onClick={() => on.onCollapse()}>
          {COLLAPSE_GLYPH}
        </button>
      </div>
      <div class="kata-popover" hidden={!state.menuOpen}>
        <div class="pin-menu" role="menu">
          <button
            type="button"
            class="menu-undo"
            disabled={!state.canUndo}
            title={state.canUndo ? UNDO_LABEL : NOTHING_TO_UNDO_LABEL}
            onClick={() => on.onUndo()}
          >
            {UNDO_LABEL}
          </button>
          <button type="button" class="menu-exam-mode" onClick={() => on.onExamToggle()}>
            {EXAM_MODE_TEXT.pinMenu}
          </button>
        </div>
      </div>
      <button
        type="button"
        class="pinbtn"
        hidden={!state.collapsed}
        title={collapsedTip}
        aria-label={collapsedTip}
        onClick={() => on.onExpand()}
      >
        <MascotIcon />
      </button>
      {state.examOn && <span class="pin-exam-dot" style={EXAM_DOT_STYLE} />}
    </div>
  );
}

/** Places the pin in parent at its stored position (clamped), then returns it ready to use. */
export async function mountPin(parent: ParentNode & Node, store: PinPositionStore, actions: PinActions): Promise<Pin> {
  const container = (parent.ownerDocument ?? (parent as Document)).createElement("div");
  parent.append(container);
  const exam = contentExamMode();

  const state: PinViewState = {
    collapsed: false,
    menuOpen: false,
    canUndo: actions.canUndo(),
    examOn: exam.isOn(),
    position: null,
  };
  const draw = (): void => render(<PinView state={state} on={handlers} />, container);
  const root = (): HTMLElement => container.firstElementChild as HTMLElement;

  // Mini-menu: closes on Escape or on a press outside the pin; the listeners exist only while it is open.
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") closeMenu();
  };
  const onOutside = (event: Event): void => {
    if (!event.composedPath().includes(root())) closeMenu();
  };
  const openMenu = (): void => {
    if (state.menuOpen) return;
    state.canUndo = actions.canUndo();
    state.menuOpen = true;
    document.addEventListener("keydown", onKeydown);
    document.addEventListener("mousedown", onOutside, true);
    document.addEventListener("click", onOutside, true);
    draw();
  };
  function closeMenu(): void {
    if (!state.menuOpen) return;
    state.menuOpen = false;
    document.removeEventListener("keydown", onKeydown);
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("click", onOutside, true);
    draw();
  }

  const place = (x: number, y: number): void => {
    const size = { width: root().offsetWidth, height: root().offsetHeight };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    state.position = clampPinPosition({ x, y }, viewport, size);
    draw();
  };
  const onResize = (): void => {
    if (state.position) place(state.position.x, state.position.y);
  };
  window.addEventListener("resize", onResize);

  // Drag: grab offset is set on pointerdown; the position is saved once, on pointerup.
  let grab: { dx: number; dy: number } | null = null;
  const onMove = (event: MouseEvent): void => {
    if (grab) place(event.clientX - grab.dx, event.clientY - grab.dy);
  };
  const onUp = (): void => {
    if (!grab) return;
    grab = null;
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onUp);
    if (state.position) void store.save(state.position);
  };

  const handlers: PinViewHandlers = {
    onMascot: () => (state.menuOpen ? closeMenu() : openMenu()),
    onCollapse: () => pin.collapse(),
    onExpand: () => pin.expand(),
    onUndo: () => {
      closeMenu();
      actions.onUndo();
    },
    onExamToggle: () => {
      // Before the first storage read resolves, isOn() is false: a click that early asks to start.
      closeMenu();
      toggleExamMode(!exam.isOn());
    },
    onGripDown: (event) => {
      const rect = root().getBoundingClientRect();
      grab = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    },
  };

  draw();
  // First spot: the stored position, else the CSS default spot. Both are clamped inside the viewport.
  // Returns false while the card has no size (hidden or not laid out yet): it then measures 0,0.
  const placeFirstSpot = (): boolean => {
    const rect = root().getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) return false;
    place(rect.left, rect.top);
    return true;
  };
  let firstSpotObserver: ResizeObserver | null = null;
  const stopFirstSpot = (): void => {
    firstSpotObserver?.disconnect();
    firstSpotObserver = null;
  };
  const stored = await store.load();
  if (stored) {
    place(stored.x, stored.y);
  } else if (!placeFirstSpot() && typeof ResizeObserver !== "undefined") {
    // Wait for the first measurable size. A drag or a stored spot that lands first wins: stop then.
    firstSpotObserver = new ResizeObserver(() => {
      if (state.position || grab || placeFirstSpot()) stopFirstSpot();
    });
    firstSpotObserver.observe(root());
  }

  const unsubscribeExam = exam.subscribe(() => {
    state.examOn = exam.isOn();
    draw();
  });
  // The flag may have finished loading while the position was read: draw what it holds now.
  if (exam.isOn() !== state.examOn) {
    state.examOn = exam.isOn();
    draw();
  }

  const pin: Pin = {
    get element() {
      return root();
    },
    get collapsed() {
      return state.collapsed;
    },
    get menuOpen() {
      return state.menuOpen;
    },
    collapse(): void {
      if (state.collapsed) return;
      closeMenu();
      state.collapsed = true;
      draw();
    },
    expand(): void {
      if (!state.collapsed) return;
      state.collapsed = false;
      draw();
    },
    dispose(): void {
      closeMenu();
      unsubscribeExam();
      stopFirstSpot();
      window.removeEventListener("resize", onResize);
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerup", onUp);
      render(null, container);
      container.remove();
    },
  };
  return pin;
}
