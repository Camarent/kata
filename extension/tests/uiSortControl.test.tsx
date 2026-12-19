import { afterEach, describe, expect, it, vi } from "vitest";
import {
  renderSortControl,
  type SortControlProps,
} from "../src/ui/sortControl";
import { SORT_TEXT } from "../src/ui/sortText";
import { TRACKS_TAB_TEXT } from "../src/ui/strings";

const LABELS = {
  name: TRACKS_TAB_TEXT.nameSort,
  topic: SORT_TEXT.topicSort,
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

function select(host: HTMLElement, cls: string): HTMLSelectElement {
  const found = host.querySelector<HTMLSelectElement>(`select.${cls}`);
  if (!found) throw new Error(`no ${cls} select`);
  return found;
}

function optionTexts(el: HTMLSelectElement): (string | null)[] {
  return [...el.options].map((o) => o.textContent);
}

function choose(el: HTMLSelectElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("sort control", () => {
  it("draws two native selects and no button", () => {
    const host = mounted(props());
    expect(host.querySelectorAll("select")).toHaveLength(2);
    expect(host.querySelector("button")).toBeNull();
  });

  it("offers the five keys in order in the key select", () => {
    const host = mounted(props({ sort: "viewed" }));
    const keys = select(host, "sort-key");
    expect(optionTexts(keys)).toEqual([
      LABELS.name,
      LABELS.topic,
      LABELS.added,
      LABELS.viewed,
      LABELS.relevance,
    ]);
    expect(keys.value).toBe("viewed");
  });

  it.each(["name", "topic", "added", "viewed", "relevance"] as const)(
    "key %s alone sets the key select value to %s",
    (key) => {
      const host = mounted(props({ sort: key }));
      expect(select(host, "sort-key").value).toBe(key);
    },
  );

  it("offers A to Z then Z to A in the order select", () => {
    const direct = mounted(props({ order: "direct" }));
    expect(optionTexts(select(direct, "sort-order"))).toEqual([
      "A to Z",
      "Z to A",
    ]);
    expect(select(direct, "sort-order").value).toBe("direct");
    const inverse = mounted(props({ order: "inverse" }));
    expect(select(inverse, "sort-order").value).toBe("inverse");
    expect(select(inverse, "sort-order").getAttribute("data-order")).toBe(
      "inverse",
    );
  });

  it("hides the keys passed in as hidden", () => {
    const host = mounted(props({ hidden: ["added", "relevance", "topic"] }));
    expect(optionTexts(select(host, "sort-key"))).toEqual([
      LABELS.name,
      LABELS.viewed,
    ]);
  });

  it("choosing a key calls onChange with that key and the current direction", () => {
    const onChange = vi.fn();
    const host = mounted(props({ order: "inverse", onChange }));
    choose(select(host, "sort-key"), "topic");
    expect(onChange).toHaveBeenCalledWith("topic", "inverse");
  });

  it("choosing Z to A calls onChange with the same key and inverse", () => {
    const onChange = vi.fn();
    const host = mounted(
      props({ sort: "relevance", order: "direct", onChange }),
    );
    choose(select(host, "sort-order"), "inverse");
    expect(onChange).toHaveBeenCalledWith("relevance", "inverse");
  });

  it("choosing A to Z calls onChange with the same key and direct", () => {
    const onChange = vi.fn();
    const host = mounted(props({ sort: "name", order: "inverse", onChange }));
    choose(select(host, "sort-order"), "direct");
    expect(onChange).toHaveBeenCalledWith("name", "direct");
  });
});
