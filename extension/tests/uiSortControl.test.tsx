import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSortControl, type SortControlProps } from "../src/ui/sortControl";
import { SORT_DIRECTION_LABEL, TRACKS_TAB_TEXT } from "../src/ui/strings";

const LABELS = {
  name: TRACKS_TAB_TEXT.nameSort,
  added: TRACKS_TAB_TEXT.addedSort,
  viewed: TRACKS_TAB_TEXT.viewedSort,
  relevance: TRACKS_TAB_TEXT.relevanceSort,
} as const;

function props(overrides: Partial<SortControlProps> = {}): SortControlProps {
  return { sort: "name", order: "direct", onChange: vi.fn(), ...overrides };
}

function mounted(p: SortControlProps): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  host.append(renderSortControl(p));
  return host;
}

function select(host: HTMLElement): HTMLSelectElement {
  const found = host.querySelector<HTMLSelectElement>(".sort select");
  if (!found) throw new Error("no sort select");
  return found;
}

function toggle(host: HTMLElement): HTMLButtonElement {
  const found = host.querySelector<HTMLButtonElement>(".sort-order");
  if (!found) throw new Error("no direction toggle");
  return found;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("sort control", () => {
  it("offers the four keys in order, with the current one selected", () => {
    const host = mounted(props({ sort: "viewed" }));
    const options = [...select(host).options];
    expect(options.map((o) => o.value)).toEqual(["name", "added", "viewed", "relevance"]);
    expect(options.map((o) => o.textContent)).toEqual([LABELS.name, LABELS.added, LABELS.viewed, LABELS.relevance]);
    expect(select(host).value).toBe("viewed");
  });

  it.each(["name", "added", "viewed", "relevance"] as const)("key %s selected alone is the only selected option", (key) => {
    const host = mounted(props({ sort: key }));
    expect([...select(host).options].filter((o) => o.selected).map((o) => o.value)).toEqual([key]);
  });

  it("hides the keys passed in as hidden", () => {
    const host = mounted(props({ hidden: ["added", "relevance"] }));
    expect([...select(host).options].map((o) => o.value)).toEqual(["name", "viewed"]);
  });

  it("choosing a key calls onChange with that key and the current direction", () => {
    const onChange = vi.fn();
    const host = mounted(props({ order: "inverse", onChange }));
    select(host).value = "added";
    select(host).dispatchEvent(new Event("change"));
    expect(onChange).toHaveBeenCalledWith("added", "inverse");
  });

  it("direct shows the Direct label, pressed false", () => {
    const host = mounted(props({ order: "direct" }));
    expect(toggle(host).textContent).toBe(SORT_DIRECTION_LABEL.direct);
    expect(toggle(host).getAttribute("aria-pressed")).toBe("false");
  });

  it("inverse shows the Inverse label, pressed true", () => {
    const host = mounted(props({ order: "inverse" }));
    expect(toggle(host).textContent).toBe(SORT_DIRECTION_LABEL.inverse);
    expect(toggle(host).getAttribute("aria-pressed")).toBe("true");
  });

  it("the toggle from direct calls onChange with inverse and the same key", () => {
    const onChange = vi.fn();
    const host = mounted(props({ sort: "relevance", order: "direct", onChange }));
    toggle(host).click();
    expect(onChange).toHaveBeenCalledWith("relevance", "inverse");
  });

  it("the toggle from inverse calls onChange with direct and the same key", () => {
    const onChange = vi.fn();
    const host = mounted(props({ sort: "name", order: "inverse", onChange }));
    toggle(host).click();
    expect(onChange).toHaveBeenCalledWith("name", "direct");
  });
});
