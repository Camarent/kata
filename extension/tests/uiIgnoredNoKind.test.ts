import { describe, expect, it, vi } from "vitest";
import { type IgnoredRowView, renderIgnoredList } from "../src/ui/panel/ignoredList";
import { IGNORED_LIST_TEXT } from "../src/ui/strings";

// The core's ignored concept carries no kind, so the row shows its label and Restore only, never a Topic or Word tag.
describe("ignored list rows carry no kind tag", () => {
  it("a row renders its label and no kind tag", () => {
    const row: IgnoredRowView = { conceptId: 4, label: "decimals" };
    const screen = renderIgnoredList({ rows: [row] }, { onRestore: vi.fn(), onUndo: vi.fn() });
    expect(screen.querySelector(".ignored-row .label")?.textContent).toBe("decimals");
    expect(screen.querySelector(".ignored-row .kind")).toBeNull();
  });

  it("a row has only the label and the Restore button, and neither tag text appears", () => {
    const row: IgnoredRowView = { conceptId: 9, label: "fractions" };
    const screen = renderIgnoredList({ rows: [row] }, { onRestore: vi.fn(), onUndo: vi.fn() });
    const item = screen.querySelector(".ignored-row");
    if (item === null) throw new Error("no .ignored-row rendered");
    expect([...item.children].map((child) => child.tagName.toLowerCase())).toEqual(["span", "wa-button"]);
    expect(item.textContent).not.toContain(IGNORED_LIST_TEXT.topic);
    expect(item.textContent).not.toContain(IGNORED_LIST_TEXT.word);
  });
});
