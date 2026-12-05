import { h, render, type ComponentChild } from "preact";

/** Renders `vnode` into a fresh detached div and returns its first element (the card). */
export function renderCard(vnode: ComponentChild): HTMLElement {
  const host = document.createElement("div");
  render(vnode, host);
  return host.firstElementChild as HTMLElement;
}

export { h };
