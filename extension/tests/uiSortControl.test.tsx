import { afterEach, describe, expect, it, vi } from "vitest";
import {
  renderSortControl,
  type SortControlProps,
} from "../src/ui/sortControl";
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

function keyButtons(host: HTMLElement): HTMLButtonElement[] {
  return [
    ...host.querySelectorAll<HTMLButtonElement>(".sort-control .sort-key"),
  ];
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
  it("offers the four keys in order, labelled as the prototype", () => {
    const host = mounted(props({ sort: "viewed" }));
    expect(keyButtons(host).map((b) => b.textContent)).toEqual([
      LABELS.name,
      LABELS.added,
      LABELS.viewed,
      LABELS.relevance,
    ]);
  });

  it("draws no native select and no button reading Direct or Inverse", () => {
    const host = mounted(props());
    expect(host.querySelector("select")).toBeNull();
    const texts = [...host.querySelectorAll("button")].map((b) =>
      b.textContent.trim(),
    );
    expect(texts).not.toContain(SORT_DIRECTION_LABEL.direct);
    expect(texts).not.toContain(SORT_DIRECTION_LABEL.inverse);
  });

  it.each(["name", "added", "viewed", "relevance"] as const)(
    "key %s pressed alone is the only pressed key",
    (key) => {
      const host = mounted(props({ sort: key }));
      expect(
        keyButtons(host)
          .filter((b) => b.getAttribute("aria-pressed") === "true")
          .map((b) => b.textContent),
      ).toEqual([LABELS[key]]);
    },
  );

  it("hides the keys passed in as hidden", () => {
    const host = mounted(props({ hidden: ["added", "relevance"] }));
    expect(keyButtons(host).map((b) => b.textContent)).toEqual([
      LABELS.name,
      LABELS.viewed,
    ]);
  });

  it("choosing a key calls onChange with that key and the current direction", () => {
    const onChange = vi.fn();
    const host = mounted(props({ order: "inverse", onChange }));
    keyButtons(host)[1]?.click();
    expect(onChange).toHaveBeenCalledWith("added", "inverse");
  });

  it("the direction button names the current direction only, with no pressed state", () => {
    const direct = mounted(props({ order: "direct" }));
    expect(toggle(direct).getAttribute("aria-label")).toBe(
      SORT_DIRECTION_LABEL.direct,
    );
    expect(toggle(direct).hasAttribute("aria-pressed")).toBe(false);
    expect(toggle(direct).getAttribute("data-order")).toBe("direct");
    const inverse = mounted(props({ order: "inverse" }));
    expect(toggle(inverse).getAttribute("aria-label")).toBe(
      SORT_DIRECTION_LABEL.inverse,
    );
    expect(toggle(inverse).hasAttribute("aria-pressed")).toBe(false);
    expect(toggle(inverse).getAttribute("data-order")).toBe("inverse");
  });

  it("the toggle from direct calls onChange with inverse and the same key", () => {
    const onChange = vi.fn();
    const host = mounted(
      props({ sort: "relevance", order: "direct", onChange }),
    );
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
