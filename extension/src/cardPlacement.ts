/** The pin's box in viewport coordinates; the cards are placed against it. */
export type AnchorRect = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

/** Gap between the pin's box and the cards, in px. shortcut: a literal, not the --space-2 token; read the token from CSS when the cards need it. */
export const CARD_PIN_GAP_PX = 8;

/**
 * Top-left of a box of `size` beside `anchor`: above the anchor with right edges aligned; below it when there is
 * no room above; left-aligned to the anchor when there is no room to its left. Clamped inside the viewport.
 */
export function anchoredBox(
  anchor: AnchorRect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const above = anchor.top - CARD_PIN_GAP_PX - size.height;
  const top = above >= 0 ? above : anchor.bottom + CARD_PIN_GAP_PX;
  const right = anchor.right - size.width;
  const left = right >= 0 ? right : anchor.left;
  return {
    left: Math.max(0, Math.min(left, viewport.width - size.width)),
    top: Math.max(0, Math.min(top, viewport.height - size.height)),
  };
}

/** Places `container` beside the pin's box `anchor`; kept until the next call and measured again on each repaint. */
export function placeCards(container: HTMLElement, anchor: AnchorRect | null): void {
  if (anchor === null) return;
  const size = { width: container.offsetWidth, height: container.offsetHeight };
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const { left, top } = anchoredBox(anchor, size, viewport);
  container.style.left = `${left}px`;
  container.style.top = `${top}px`;
}
