/**
 * Floating pin: the mascot button opens a mini-menu with one Undo. The pin drags to a stored
 * spot, collapses to a small icon button and expands again. Esc closes the menu.
 * Screens: "pin" when expanded, "pin-collapsed" when collapsed. The pin is a Preact component
 * mounted into the parent (the card shadow root); each state change draws it again.
 */
import { render } from "preact";
import { contentExamMode, toggleExamMode } from "../../examModeContent";
import { type PinPositionStore, clampPinPosition } from "./pinPosition";
import { PinView, type PinPage, type PinViewHandlers, type PinViewState, type ScanState } from "./pinView";

export type { PinPage, ScanState } from "./pinView";

/** Gap between the pin and the open menu; the same as --space-2 in cardCss. */
const MENU_GAP_PX = 8;

/** Undo state and actions the mini-menu calls. */
export interface PinActions {
  /** Label of the last action Undo would revert; null when there is nothing to undo. */
  lastAction(): string | null;
  onUndo(): void;
  /** shortcut: no-op when absent. */
  onScan?(): void;
  /** shortcut: no-op when absent. */
  onStop?(): void;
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
  /** Draws the scan state in the mini-menu, with the scan button when idle and the stop button while running. */
  setStatus(next: ScanState): void;
  /** Draws the page facts the bar shows: the new-concept count, focus mode and server down. */
  setPage(next: PinPage): void;
  /** Closes the menu, removes the listeners and the element. */
  dispose(): void;
}

/** Places the pin in parent at its stored position (clamped), then returns it ready to use. */
export async function mountPin(parent: ParentNode & Node, store: PinPositionStore, actions: PinActions): Promise<Pin> {
  const container = (parent.ownerDocument ?? (parent as Document)).createElement("div");
  parent.append(container);
  const exam = contentExamMode();

  const state: PinViewState = {
    collapsed: false,
    menuOpen: false,
    lastAction: actions.lastAction(),
    examOn: exam.isOn(),
    position: null,
    scan: { status: "idle" },
    page: { newCount: null, focusOn: false, serverDown: false },
    menuBelow: false,
    menuAlignLeft: false,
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
    state.lastAction = actions.lastAction();
    state.menuOpen = true;
    document.addEventListener("keydown", onKeydown);
    document.addEventListener("mousedown", onOutside, true);
    document.addEventListener("click", onOutside, true);
    draw();
    updateMenuSide();
  };
  function closeMenu(): void {
    if (!state.menuOpen) return;
    state.menuOpen = false;
    document.removeEventListener("keydown", onKeydown);
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("click", onOutside, true);
    draw();
  }

  // The open menu opens above the pin and right-aligned to it. Near a viewport edge it flips below the pin
  // (no room above) or aligns to the pin's left edge (no room to the left). Measured again on every move.
  const updateMenuSide = (): void => {
    if (!state.menuOpen) return;
    const popover = root().querySelector<HTMLElement>(".kata-popover");
    const pinRect = root().getBoundingClientRect();
    const menuBelow = pinRect.top - (popover?.offsetHeight ?? 0) - MENU_GAP_PX < 0;
    const menuAlignLeft = pinRect.right - (popover?.offsetWidth ?? 0) < 0;
    if (menuBelow === state.menuBelow && menuAlignLeft === state.menuAlignLeft) return;
    state.menuBelow = menuBelow;
    state.menuAlignLeft = menuAlignLeft;
    draw();
  };

  const place = (x: number, y: number): void => {
    const size = { width: root().offsetWidth, height: root().offsetHeight };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    state.position = clampPinPosition({ x, y }, viewport, size);
    draw();
    updateMenuSide();
  };
  // The button the user sees in the current state: the mascot when expanded, the icon when collapsed.
  const visibleButtonRect = (): DOMRect | null => {
    const visible = [...root().querySelectorAll<HTMLElement>(".pinbtn")].find((button) => button.offsetWidth > 0);
    return visible ? visible.getBoundingClientRect() : null;
  };
  // Changes the screen and keeps the visible button on the same spot: the pin does not jump on collapse or expand.
  const switchScreen = (change: () => void): void => {
    const before = visibleButtonRect();
    change();
    draw();
    const after = visibleButtonRect();
    if (!before || !after) return;
    const rect = root().getBoundingClientRect();
    place(rect.left + before.left - after.left, rect.top + before.top - after.top);
  };
  const onResize = (): void => {
    if (state.position) place(state.position.x, state.position.y);
  };
  window.addEventListener("resize", onResize);

  // Drag: grab offset is set on pointerdown; the position is saved once, on pointerup.
  // While dragging, the page cannot select text: the root's user-select is none until the drag ends.
  let grab: { dx: number; dy: number } | null = null;
  let savedUserSelect = "";
  const onMove = (event: MouseEvent): void => {
    if (grab) place(event.clientX - grab.dx, event.clientY - grab.dy);
  };
  const endDrag = (): void => {
    grab = null;
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerup", onUp);
    document.removeEventListener("pointercancel", onCancel);
    document.documentElement.style.userSelect = savedUserSelect;
  };
  const onUp = (): void => {
    if (!grab) return;
    endDrag();
    if (state.position) void store.save(state.position);
  };
  const onCancel = (): void => {
    if (grab) endDrag();
  };

  const handlers: PinViewHandlers = {
    onMascot: () => (state.menuOpen ? closeMenu() : openMenu()),
    onCollapse: () => pin.collapse(),
    onExpand: () => pin.expand(),
    onUndo: () => {
      closeMenu();
      actions.onUndo();
    },
    onScan: () => actions.onScan?.(),
    onStop: () => actions.onStop?.(),
    onExamToggle: () => {
      // Before the first storage read resolves, isOn() is false: a click that early asks to start.
      closeMenu();
      toggleExamMode(!exam.isOn());
    },
    onGripDown: (event) => {
      // A second pointer while a drag runs is ignored: it would save "none" as the user-select to restore.
      if (grab) return;
      // No default action: the browser must not start a text selection from the grip.
      event.preventDefault();
      const rect = root().getBoundingClientRect();
      grab = { dx: event.clientX - rect.left, dy: event.clientY - rect.top };
      (event.currentTarget as Element).setPointerCapture(event.pointerId);
      savedUserSelect = document.documentElement.style.userSelect;
      document.documentElement.style.userSelect = "none";
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      document.addEventListener("pointercancel", onCancel);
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
      switchScreen(() => {
        state.collapsed = true;
      });
    },
    expand(): void {
      if (!state.collapsed) return;
      switchScreen(() => {
        state.collapsed = false;
      });
    },
    setStatus(next: ScanState): void {
      state.scan = next;
      draw();
    },
    setPage(next: PinPage): void {
      state.page = next;
      draw();
    },
    dispose(): void {
      closeMenu();
      unsubscribeExam();
      stopFirstSpot();
      window.removeEventListener("resize", onResize);
      if (grab) endDrag();
      render(null, container);
      container.remove();
    },
  };
  return pin;
}
