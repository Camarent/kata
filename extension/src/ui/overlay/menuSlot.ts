/**
 * The one open page menu per document. Each menu passes its close function when it opens; opening a
 * menu closes the menu that was open before, so a word menu, a block menu and an image menu never
 * stay open together.
 */

export type MenuClose = () => void;

const openMenus = new WeakMap<Document, MenuClose>();

/** Closes the menu open in `doc` (if other than `close`), then makes `close` the open menu. */
export function claimMenuSlot(doc: Document, close: MenuClose): void {
  const previous = openMenus.get(doc);
  if (previous !== undefined && previous !== close) previous();
  openMenus.set(doc, close);
}

/** Clears the slot when `close` is the menu open in `doc`. A menu calls this when it closes. */
export function releaseMenuSlot(doc: Document, close: MenuClose): void {
  if (openMenus.get(doc) === close) openMenus.delete(doc);
}
