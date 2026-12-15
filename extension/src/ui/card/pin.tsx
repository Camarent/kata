/**
 * Floating pin: the bar holds the grip, the mascot (opens and closes the main card), Undo, the count,
 * the connection dot and the collapse cross. The pin drags to a stored spot, collapses to a small icon
 * button (its press opens the card) and expands again.
 * Screens: "pin" when expanded, "pin-collapsed" when collapsed. The pin is a Preact component
 * mounted into the parent (the card shadow root); each state change draws it again.
 */
import { render } from "preact";
import { contentExamMode } from "../../examModeContent";
import { type PinPositionStore, clampPinPosition } from "./pinPosition";
import { PinView, type PinPage, type PinViewHandlers, type PinViewState, type ScanState } from "./pinView";

export type { PinPage, ScanState } from "./pinView";

/** Undo state and actions the bar calls. */
export interface PinActions {
  /** Label of the last action Undo would revert; null when there is nothing to undo. */
  lastAction(): string | null;
  onUndo(): void;
  /** shortcut: no-op when absent. */
  onMascot?(): void;
  /** Called when the collapsed icon is pressed, after the pin expands. shortcut: no-op when absent. */
  onIconOpen?(): void;
  /** Called after each place: a drag, a screen switch or a resize. The rect is the pin's box. shortcut: no-op when absent. */
  onMoved?(rect: DOMRect): void;
}

export interface Pin {
  /** Root element of the pin; attached to the parent given to mountPin. */
  readonly element: HTMLElement;
  readonly collapsed: boolean;
  /** Shows the small icon button. No-op when already collapsed. */
  collapse(): void;
  /** Shows the full pin again. No-op when already expanded. */
  expand(): void;
  /** Reads the last action again and draws the Undo button: called whenever an undoable action is recorded or undone. */
  refreshUndo(): void;
  /** Stores the scan state of the last scan. The bar does not draw it; the card shows the scan. */
  setStatus(next: ScanState): void;
  /** Draws the page facts the bar shows: the new-concept count, focus mode and server down. */
  setPage(next: PinPage): void;
  /** Removes the listeners and the element. */
  dispose(): void;
}

/** Places the pin in parent at its stored position (clamped), then returns it ready to use. */
export async function mountPin(parent: ParentNode & Node, store: PinPositionStore, actions: PinActions): Promise<Pin> {
  const container = (parent.ownerDocument ?? (parent as Document)).createElement("div");
  parent.append(container);
  const exam = contentExamMode();

  const state: PinViewState = {
    collapsed: false,
    lastAction: actions.lastAction(),
    examOn: exam.isOn(),
    position: null,
    scan: { status: "idle" },
    page: { newCount: null, focusOn: false, serverDown: false },
  };
  const draw = (): void => render(<PinView state={state} on={handlers} />, container);
  const root = (): HTMLElement => container.firstElementChild as HTMLElement;

  const refreshUndo = (): void => {
    state.lastAction = actions.lastAction();
    draw();
  };

  const place = (x: number, y: number): void => {
    // Fractional box: offsetWidth rounds, and a rounded-up clamp lets the pin's real edge past the viewport.
    const box = root().getBoundingClientRect();
    const size = { width: box.width, height: box.height };
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    state.position = clampPinPosition({ x, y }, viewport, size);
    draw();
    actions.onMoved?.(root().getBoundingClientRect());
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
  // The drag listeners sit on window in the capture phase: a page handler that stops propagation cannot swallow them.
  const endDrag = (): void => {
    grab = null;
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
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

  // The press handlers call these, not the Pin object: the object is built after the position read, and a press before that must work.
  const collapse = (): void => {
    if (state.collapsed) return;
    switchScreen(() => {
      state.collapsed = true;
    });
  };
  const expand = (): void => {
    if (!state.collapsed) return;
    switchScreen(() => {
      state.collapsed = false;
    });
  };

  const handlers: PinViewHandlers = {
    onMascot: () => actions.onMascot?.(),
    onCollapse: collapse,
    onExpand: () => {
      expand();
      actions.onIconOpen?.();
    },
    onUndo: () => {
      actions.onUndo();
      refreshUndo();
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
      window.addEventListener("pointermove", onMove, true);
      window.addEventListener("pointerup", onUp, true);
      window.addEventListener("pointercancel", onCancel, true);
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
    collapse,
    expand,
    refreshUndo,
    setStatus(next: ScanState): void {
      state.scan = next;
      draw();
    },
    setPage(next: PinPage): void {
      state.page = next;
      draw();
    },
    dispose(): void {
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
