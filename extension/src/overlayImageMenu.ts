import type { RuntimeLike } from "./messages";
import { type ImageMenuActions, renderImageMenu, renderImagePin, type ImageConcept } from "./ui/overlay/imageMenu";
import { IMAGE_PIN_MENU_TEXT } from "./ui/strings";
import { createLastActionStore, type LastActionStore } from "./ui/undo";
import { placeBelow, setConcepts } from "./overlayActions";
import { openListPicker } from "./overlayBlockMenu";
import { claimMenuSlot, releaseMenuSlot } from "./ui/overlay/menuSlot";

/**
 * Image pin: a small pin button shown over a page image while the pointer is on the image; hovering
 * the pin (or pressing it) opens the image menu under the image. Image concepts need a vision model (D33), so the menu shows
 * its empty state. Its bulk and concept buttons send `panel:setConcept` through setConcepts; with no concepts, they send nothing.
 */
function attachImageMenu(
  doc: Document,
  runtime: RuntimeLike,
  store: LastActionStore,
  img: HTMLImageElement,
): () => void {
  let pin: HTMLElement | null = null;
  let menu: HTMLElement | null = null;
  const hidePin = (): void => {
    pin?.remove();
    pin = null;
  };
  const closeMenu = (): void => {
    menu?.remove();
    menu = null;
    releaseMenuSlot(doc, closeMenu);
  };
  const openMenu = (): void => {
    hidePin();
    if (menu !== null) return;
    claimMenuSlot(doc, closeMenu);
    // Image concepts need a vision model (D33): no image has concepts yet, so the menu shows its empty state.
    const concepts: ImageConcept[] = [];
    const actions: ImageMenuActions = {
      onAddAll: () => {
        const card = menu?.firstElementChild;
        if (!(card instanceof HTMLElement)) return;
        openListPicker(doc, runtime, card, concepts.map((concept) => concept.conceptId), closeMenu);
      },
      onBulk: (state) => setConcepts(runtime, store, concepts.map((concept) => concept.conceptId), state),
      onConcept: (conceptId, state) => {
        // Only a concept the menu lists is set.
        if (concepts.some((listed) => listed.conceptId === conceptId)) setConcepts(runtime, store, [conceptId], state);
      },
    };
    menu = renderImageMenu(doc, "empty", concepts, actions);
    // Leaving the menu closes it, unless the pointer moves back onto the image.
    menu.addEventListener("mouseleave", (event) => {
      const next = (event as MouseEvent).relatedTarget;
      if (next instanceof Node && img.contains(next)) return;
      closeMenu();
    });
    placeBelow(menu, img);
  };
  const showPin = (): void => {
    if (pin !== null || menu !== null) return;
    const container = renderImagePin(doc, IMAGE_PIN_MENU_TEXT.header, {
      onOpen: openMenu,
      onLeave: (next) => {
        if (!(next instanceof Node && img.contains(next))) hidePin();
      },
    });
    const rect = img.getBoundingClientRect();
    const view = doc.defaultView;
    container.style.position = "absolute";
    // Top-right corner inside the image: the pin's own width is taken off the image's right edge (the
    // container has no width of its own, so a transform would not move the pin).
    const pinWidth = container.firstElementChild?.getBoundingClientRect().width ?? 0;
    container.style.top = `${rect.top + (view?.scrollY ?? 0)}px`;
    container.style.left = `${rect.right - pinWidth + (view?.scrollX ?? 0)}px`;
    pin = container;
  };
  const leaveImage = (event: Event): void => {
    const next = (event as MouseEvent).relatedTarget;
    // The pin sits in the overlay shadow root: from the page the pointer's target there is the overlay host.
    const root = pin?.getRootNode();
    const host = root instanceof ShadowRoot ? root.host : null;
    if (next instanceof Node && (pin?.contains(next) || next === host)) return;
    hidePin();
  };
  img.addEventListener("mouseenter", showPin);
  img.addEventListener("mouseleave", leaveImage);
  return () => {
    img.removeEventListener("mouseenter", showPin);
    img.removeEventListener("mouseleave", leaveImage);
    hidePin();
    closeMenu();
  };
}

/**
 * Attaches the image menu to every `img` of `doc`, the ones present now and the ones added later
 * (lazy load, single-page apps); returns the detach that removes them all. Called once per page by
 * the content script.
 */
export function attachImageMenus(
  doc: Document,
  runtime: RuntimeLike,
  store: LastActionStore = createLastActionStore(),
): () => void {
  const detaches = new Map<HTMLImageElement, () => void>();
  const attachTo = (img: HTMLImageElement): void => {
    if (!detaches.has(img)) detaches.set(img, attachImageMenu(doc, runtime, store, img));
  };
  const attachWithin = (root: Element): void => {
    if (root instanceof HTMLImageElement) attachTo(root);
    for (const img of Array.from(root.querySelectorAll("img"))) attachTo(img);
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      for (const node of Array.from(record.addedNodes)) {
        if (node instanceof Element) attachWithin(node);
      }
    }
  });
  attachWithin(doc.documentElement);
  observer.observe(doc.documentElement, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    for (const detach of detaches.values()) detach();
    detaches.clear();
  };
}
