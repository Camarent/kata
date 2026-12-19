// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { renderStateMenu, type StateButtonTag } from "../src/ui/stateMenu";
import type { ReviewState } from "../src/messages";

/** Labels of the state buttons in menu order: the same group in card and panel. */
const ORDER = ["New", "Learning", "Known"];

function buttonsOf(tag: StateButtonTag, current: ReviewState | null): HTMLElement[] {
  const menu = renderStateMenu(current, vi.fn(), tag);
  document.body.appendChild(menu);
  return Array.from(menu.querySelectorAll<HTMLElement>(".state-button"));
}

describe("state menu parity", () => {
  it.each<StateButtonTag>(["button", "wa-button"])("renders New, Learning, Known in order for %s", (tag) => {
    const buttons = buttonsOf(tag, null);
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(ORDER);
    expect(buttons.every((b) => b.tagName.toLowerCase() === tag)).toBe(true);
    document.body.innerHTML = "";
  });

  it.each<StateButtonTag>(["button", "wa-button"])("marks exactly one button pressed for %s", (tag) => {
    const buttons = buttonsOf(tag, "learning");
    const pressed = buttons.filter((b) => b.getAttribute("aria-pressed") === "true");
    expect(pressed.map((b) => b.getAttribute("aria-label"))).toEqual(["Learning"]);
    document.body.innerHTML = "";
  });

  it("gives the card and the panel the same group, labels and pressed state", () => {
    const card = buttonsOf("button", "known");
    const panel = buttonsOf("wa-button", "known");
    const shape = (list: HTMLElement[]) =>
      list.map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-pressed")]);
    expect(shape(panel)).toEqual(shape(card));
    document.body.innerHTML = "";
  });

  it("marks no button pressed when the current state is null", () => {
    const buttons = buttonsOf("button", null);
    expect(buttons.every((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);
    document.body.innerHTML = "";
  });
});
