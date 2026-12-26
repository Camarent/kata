/** The pin's box in viewport coordinates; the cards are placed against it. */
export type AnchorRect = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

/** Gap between the pin's box and the cards, in px. shortcut: a literal, not the --space-2 token; read the token from CSS when the cards need it. */
const CARD_PIN_GAP_PX = 8;

type Side = "above" | "below";

/** Free space in px on each side of the pin's box, between the gap and the viewport edge. Negative when there is none. */
function roomBySide(anchor: AnchorRect, viewportHeight: number): Record<Side, number> {
  return {
    above: anchor.top - CARD_PIN_GAP_PX,
    below: viewportHeight - anchor.bottom - CARD_PIN_GAP_PX,
  };
}

/** Above the pin when `height` fits there, else below when it fits, else the side with more free space. */
function pickSide(room: Record<Side, number>, height: number): Side {
  if (height <= room.above) return "above";
  if (height <= room.below) return "below";
  return room.above >= room.below ? "above" : "below";
}

/** Left edge for a box of `width`: right edge aligned to the pin; left-aligned to the pin when there is no room to its left. Clamped inside the viewport. */
function leftOf(anchor: AnchorRect, width: number, viewportWidth: number): number {
  const right = anchor.right - width;
  const left = right >= 0 ? right : anchor.left;
  return Math.max(0, Math.min(left, viewportWidth - width));
}

/**
 * Places `container` beside the pin's box `anchor`. The side is picked by `pickSide`; the container is capped to that
 * side's free space and scrolls past it. Its natural height is `scrollHeight`, so a capped container still reports it.
 * Kept until the next call and measured again on each repaint.
 */
export function placeCards(container: HTMLElement, anchor: AnchorRect | null): void {
  if (anchor === null) return;
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const room = roomBySide(anchor, viewport.height);
  const side = pickSide(room, container.scrollHeight);
  const freeHeight = Math.max(0, room[side]);
  const height = Math.min(container.scrollHeight, freeHeight);
  const width = container.offsetWidth;
  const top = side === "above" ? anchor.top - CARD_PIN_GAP_PX - height : anchor.bottom + CARD_PIN_GAP_PX;
  container.style.maxHeight = `${freeHeight}px`;
  container.style.overflowY = "auto";
  container.style.left = `${leftOf(anchor, width, viewport.width)}px`;
  container.style.top = `${Math.max(0, Math.min(top, viewport.height - height))}px`;
}

// A card that grows after placement (a question, a result) is placed again, so it stays off the pin and
// inside the window. The ResizeObserver covers layout-driven growth; the MutationObserver covers render-driven
// growth (a component re-renders inside the container) and delivers as a microtask, not only when the browser
// produces a frame, so headless pages re-place too.
// The observer callback defers the re-placement to a frame: placing the card sets maxHeight on the observed
// container, and a size change made inside the observer callback is undelivered (ResizeObserver loop error).
/**
 * Calls `replace` whenever `container` changes size or its content changes. Returns a function that disconnects
 * both observers. A frame pending when the watcher is disconnected still calls `replace`: `replace` must check its own state.
 */
export function watchPlacement(container: HTMLElement, replace: () => void): () => void {
  const resizeObserver =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => requestAnimationFrame(replace));
  resizeObserver?.observe(container);
  const mutationObserver =
    typeof MutationObserver === "undefined" ? null : new MutationObserver(replace);
  mutationObserver?.observe(container, { childList: true, subtree: true, characterData: true });
  return (): void => {
    resizeObserver?.disconnect();
    mutationObserver?.disconnect();
  };
}
