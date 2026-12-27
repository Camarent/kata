// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderReview } from "../src/ui/panel/review";
import { drawInScope } from "../src/ui/jsx/keptHosts";
import type { ReviewHandlers } from "../src/types";
import type { ReviewRow } from "../src/messages";
import type { ReviewSortChoice } from "../src/coreClientTypes";
import { failureMessage } from "../src/ui/failureMessages";

function handlers(overrides: Partial<ReviewHandlers> = {}): ReviewHandlers {
  return { onSet: vi.fn(async () => undefined), ...overrides };
}

function row(
  conceptId: number,
  label: string,
  state: ReviewRow["state"] = null,
  extra: Partial<ReviewRow> = {},
): ReviewRow {
  return { conceptId, label, state, evidence: "", ...extra };
}

/** Button of the toolbar or a row by its visible text, or by aria-label for the icon-only state buttons. */
function byText(scope: Element, text: string): HTMLButtonElement {
  const found = buttons(scope).find(
    (b) => b.textContent === text || b.getAttribute("aria-label") === text,
  );
  if (!found) throw new Error(`no button ${text}`);
  return found;
}

function rowButtons(item: Element): HTMLButtonElement[] {
  return [
    ...item.querySelectorAll(".state-menu wa-button"),
  ] as HTMLButtonElement[];
}

function labels(): (string | null | undefined)[] {
  return [...root.querySelectorAll(".label")].map((n) => n.textContent);
}

const flush = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

function buttons(item: Element): HTMLButtonElement[] {
  return [...item.querySelectorAll("button, wa-button")];
}

function pressed(item: Element): (string | null)[] {
  return rowButtons(item).map((b) => b.getAttribute("aria-pressed"));
}

function key(target: Element, k: string): void {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
  );
}

let root: HTMLElement;

describe("renderReview", () => {
  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("renders each state as pressed and null as none", () => {
    renderReview(
      root,
      [
        row(1, "a", "known"),
        row(2, "b", "learning"),
        row(3, "c", "new"),
        row(4, "d", null),
      ],
      handlers(),
    );
    const items = [...root.querySelectorAll("li")];
    expect(items.map(pressed)).toEqual([
      ["false", "false", "true"],
      ["false", "true", "false"],
      ["true", "false", "false"],
      ["false", "false", "false"],
    ]);
    expect(
      items[0].querySelector('[role="group"]')?.getAttribute("aria-label"),
    ).toBe("State of a");
    expect(
      rowButtons(items[0]).map((b) => b.getAttribute("aria-label")),
    ).toEqual(["New", "Learning", "Known"]);
  });

  it("a row in state known shows its .state-known button pressed", () => {
    renderReview(root, [row(1, "a", "known")], handlers());
    const item = root.querySelector("li");
    expect(
      item?.querySelector(".state-known")?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      item?.querySelector(".state-new")?.getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("click calls onSet and updates aria-pressed", async () => {
    const h = handlers();
    renderReview(root, [row(7, "a")], h);
    rowButtons(root)[1].click();
    await flush();
    expect(h.onSet).toHaveBeenCalledWith(7, "learning");
    expect(pressed(root)).toEqual(["false", "true", "false"]);
  });

  it("shows the error, keeps state and re-enables buttons", async () => {
    const h = handlers({
      onSet: vi.fn(async () => Promise.reject(new Error("Failed to fetch"))),
    });
    renderReview(root, [row(1, "a", "known")], h);
    rowButtons(root)[0].click();
    await flush();
    expect(root.querySelector(".state-menu .note")?.textContent).toBe(
      failureMessage("network").message,
    );
    expect(pressed(root)).toEqual(["false", "false", "true"]);
    expect(rowButtons(root).every((b) => !b.disabled)).toBe(true);
  });

  it("moves focus between rows with ArrowDown and ArrowUp", () => {
    renderReview(root, [row(1, "a"), row(2, "b")], handlers());
    const items = [...root.querySelectorAll("li")];
    // jsdom does not move focus into a Web Awesome wa-button, so the focus call itself is the check.
    const nextFocus = vi.spyOn(rowButtons(items[1])[0], "focus");
    key(rowButtons(items[0])[1], "ArrowDown");
    expect(nextFocus).toHaveBeenCalledTimes(1);
    const prevFocus = vi.spyOn(rowButtons(items[0])[0], "focus");
    key(rowButtons(items[1])[0], "ArrowUp");
    expect(prevFocus).toHaveBeenCalledTimes(1);
  });

  it("sets known, learning, new with keys 1, 2, 3", async () => {
    const h = handlers();
    renderReview(root, [row(9, "a")], h);
    const first = rowButtons(root)[0];
    for (const k of ["1", "2", "3"]) {
      key(first, k);
      await flush();
    }
    expect(vi.mocked(h.onSet).mock.calls).toEqual([
      [9, "known"],
      [9, "learning"],
      [9, "new"],
    ]);
  });

  it("ignores keys while a save is in flight", async () => {
    let release: () => void = () => undefined;
    const h = handlers({
      onSet: vi.fn(() => new Promise<void>((resolve) => (release = resolve))),
    });
    renderReview(root, [row(1, "a")], h);
    const first = rowButtons(root)[0];
    key(first, "1");
    key(first, "2");
    expect(h.onSet).toHaveBeenCalledTimes(1);
    release();
    await flush();
    key(first, "2");
    expect(h.onSet).toHaveBeenCalledTimes(2);
  });

  it("shows text for an empty list", () => {
    renderReview(root, [], handlers());
    expect(root.querySelector("p")?.textContent).toBe("No concepts to review");
    expect(root.querySelector("li")).toBeNull();
  });

  it("keeps markup in a label as text", () => {
    renderReview(root, [row(1, "<b>bold</b>")], handlers());
    expect(root.querySelector("b")).toBeNull();
    expect(root.querySelector(".label")?.textContent).toBe("<b>bold</b>");
  });

  it("starts with every area collapsed and shows counts", () => {
    renderReview(
      root,
      [
        row(1, "a", "known", { area: "Math" }),
        row(2, "b", "new", { area: "Math" }),
        row(3, "c", "new", { area: "Art" }),
      ],
      handlers(),
    );
    const areas = [...root.querySelectorAll("details")];
    expect(areas.map((d) => d.open)).toEqual([false, false]);
    expect(areas[0].querySelector("summary")?.textContent).toBe(
      "Math (2) New 1, Learning 0, Known 1",
    );
  });

  it("Expand all and Collapse all toggle every area", async () => {
    renderReview(
      root,
      [row(1, "a", null, { area: "Math" }), row(2, "b", null, { area: "Art" })],
      handlers(),
    );
    byText(root, "Expand all").click();
    await flush();
    expect([...root.querySelectorAll("details")].every((d) => d.open)).toBe(
      true,
    );
    byText(root, "Collapse all").click();
    await flush();
    expect([...root.querySelectorAll("details")].some((d) => d.open)).toBe(
      false,
    );
  });

  it("search narrows the rows", async () => {
    renderReview(root, [row(1, "Alpha"), row(2, "Beta")], handlers());
    const input = root.querySelector("input[type=search]") as HTMLInputElement;
    input.value = "bet";
    input.dispatchEvent(new Event("input"));
    await flush();
    expect(labels()).toEqual(["Beta"]);
    expect(root.querySelector(".review-total")?.textContent).toBe(
      "1 of 2 concepts",
    );
  });

  it.each([
    ["New", ["n"]],
    ["Learning", ["l"]],
    ["Known", ["k"]],
  ])("state filter %s narrows the rows", async (name, expected) => {
    renderReview(
      root,
      [row(1, "n", "new"), row(2, "l", "learning"), row(3, "k", "known")],
      handlers(),
    );
    const filterButton = byText(
      root.querySelector(".review-toolbar") as Element,
      name,
    );
    filterButton.click();
    await flush();
    expect(filterButton.getAttribute("aria-pressed")).toBe("true");
    expect(labels()).toEqual(expected);
  });

  it("a saved state survives a redraw from search", async () => {
    renderReview(root, [row(1, "a", "new")], handlers());
    const details = root.querySelector("details") as HTMLDetailsElement;
    details.open = true;
    byText(root.querySelector(".review-tree") as Element, "Known").click();
    await flush();
    const input = root.querySelector("input[type=search]") as HTMLInputElement;
    input.value = "a";
    input.dispatchEvent(new Event("input"));
    expect(pressed(root.querySelector("li") as Element)).toEqual([
      "false",
      "false",
      "true",
    ]);
  });

  it("does not mutate the caller's rows when a state is saved", async () => {
    const rows = [row(1, "a", "new")];
    renderReview(root, rows, handlers());
    (root.querySelector("details") as HTMLDetailsElement).open = true;
    byText(root.querySelector(".review-tree") as Element, "Known").click();
    await flush();
    expect(rows[0]?.state).toBe("new");
  });

  it("a redraw with changed rows shows the new pressed state", () => {
    const draw = (rows: ReviewRow[]): void =>
      drawInScope(root, "review", () => renderReview(root, rows, handlers()));
    draw([row(1, "a", "new")]);
    expect(pressed(root.querySelector("li") as Element)).toEqual([
      "true",
      "false",
      "false",
    ]);
    draw([row(1, "a", "known")]);
    expect(pressed(root.querySelector("li") as Element)).toEqual([
      "false",
      "false",
      "true",
    ]);
  });

  it("a redraw with a changed sort updates the sort control and its handler", () => {
    const onSort = vi.fn();
    const draw = (sort: ReviewSortChoice): void =>
      drawInScope(root, "review", () =>
        renderReview(root, [row(1, "a")], handlers({ onSort }), sort),
      );
    draw({ sort: "name", order: "asc" });
    draw({ sort: "name", order: "desc" });
    const order = root.querySelector<HTMLSelectElement>(".sort-order");
    expect(order?.getAttribute("data-order")).toBe("inverse");
    const keySelect = root.querySelector<HTMLSelectElement>(".sort-key");
    keySelect!.value = "added";
    keySelect!.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onSort).toHaveBeenCalledWith({ sort: "added", order: "desc" });
  });

  it("a redraw with a changed sort keeps one sort control", () => {
    const draw = (): void =>
      drawInScope(root, "review", () =>
        renderReview(root, [row(1, "a")], handlers()),
      );
    draw();
    draw();
    expect(root.querySelectorAll(".sort-control")).toHaveLength(1);
  });

  it("a redraw with changed rows drops a state saved before it", async () => {
    const draw = (rows: ReviewRow[]): void =>
      drawInScope(root, "review", () => renderReview(root, rows, handlers()));
    draw([row(1, "a", "new")]);
    (root.querySelector("details") as HTMLDetailsElement).open = true;
    byText(root.querySelector(".review-tree") as Element, "Learning").click();
    await flush();
    draw([row(1, "a", "known")]);
    expect(pressed(root.querySelector("li") as Element)).toEqual([
      "false",
      "false",
      "true",
    ]);
  });

  it("a failed keyboard save shows the error in the row note and reverts", async () => {
    const onSet = vi.fn(async () => {
      throw new Error("Failed to fetch");
    });
    renderReview(root, [row(1, "a", "new")], handlers({ onSet }));
    const item = root.querySelector("li") as Element;
    key(item, "1");
    await flush();
    expect(item.querySelector(".note")?.textContent).toBe(
      failureMessage("network").message,
    );
    expect(pressed(item)).toEqual(["true", "false", "false"]);
  });

  it("a later rejected button click replaces a keyboard error note", async () => {
    let calls = 0;
    const onSet = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("Failed to fetch");
      throw new Error("boom");
    });
    renderReview(root, [row(1, "a", "new")], handlers({ onSet }));
    const item = root.querySelector("li") as Element;
    key(item, "1");
    await flush();
    expect(item.querySelector(".note")?.textContent).toBe(
      failureMessage("network").message,
    );
    (item.querySelector(".state-new") as HTMLElement).click();
    await flush();
    expect(item.querySelector(".note")?.textContent).toBe(
      failureMessage("unknown").message,
    );
  });

  it("Only this page keeps rows of the page", async () => {
    renderReview(
      root,
      [
        row(1, "on", null, { onPage: true }),
        row(2, "off", null, { onPage: false }),
      ],
      handlers(),
    );
    const box = root.querySelector(".only-page input") as HTMLInputElement;
    box.checked = true;
    box.dispatchEvent(new Event("change"));
    await flush();
    expect(labels()).toEqual(["on"]);
  });

  it("keeps a row saved under a state filter until the next filter change", async () => {
    renderReview(root, [row(1, "a", "known"), row(2, "b", "new")], handlers());
    byText(root.querySelector(".review-toolbar") as Element, "Known").click();
    await flush();
    expect(labels()).toEqual(["a"]);
    key(root.querySelector("li") as Element, "2");
    await flush();
    expect(labels()).toEqual(["a"]);
    byText(root.querySelector(".review-toolbar") as Element, "New").click();
    await flush();
    expect(labels()).toEqual(["b"]);
  });
});

describe("review sort", () => {
  it("shows the sort control with the given key and direction", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderReview(root, [row(1, "a")], handlers(), {
      sort: "viewed",
      order: "desc",
    });
    expect(
      root.querySelector<HTMLSelectElement>(".sort-row .sort-key")?.value,
    ).toBe("viewed");
    expect(
      root.querySelector(".sort-row .sort-order")?.getAttribute("data-order"),
    ).toBe("inverse");
    root.remove();
  });

  it("choosing a key calls onSort with that key in the current order", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const onSort = vi.fn();
    renderReview(root, [row(1, "a")], handlers({ onSort }), {
      sort: "name",
      order: "desc",
    });
    const keySelect = root.querySelector<HTMLSelectElement>(
      ".sort-row .sort-key",
    );
    if (!keySelect) throw new Error("no sort key select");
    keySelect.value = "added";
    keySelect.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onSort).toHaveBeenCalledWith({ sort: "added", order: "desc" });
    root.remove();
  });

  it("the direction select calls onSort with the flipped order and the same key", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const onSort = vi.fn();
    renderReview(root, [row(1, "a")], handlers({ onSort }), {
      sort: "relevance",
      order: "asc",
    });
    const orderSelect = root.querySelector<HTMLSelectElement>(
      ".sort-row .sort-order",
    );
    if (!orderSelect) throw new Error("no sort order select");
    orderSelect.value = "inverse";
    orderSelect.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onSort).toHaveBeenCalledWith({ sort: "relevance", order: "desc" });
    root.remove();
  });
});

describe("review quiz button", () => {
  it("server up: Quiz me is enabled and shows no server-down reason", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderReview(
      root,
      [row(1, "a")],
      handlers(),
      { sort: "name", order: "direct" },
      false,
    );
    expect(root.querySelector<HTMLButtonElement>("button.quiz")?.disabled).toBe(
      false,
    );
    expect(root.querySelector(".server-down")).toBeNull();
    root.remove();
  });

  it("server down: Quiz me is disabled with the server-down reason", () => {
    const root = document.createElement("div");
    document.body.append(root);
    renderReview(
      root,
      [row(1, "a")],
      handlers(),
      { sort: "name", order: "direct" },
      true,
    );
    expect(root.querySelector<HTMLButtonElement>("button.quiz")?.disabled).toBe(
      true,
    );
    expect(root.querySelector(".server-down")?.textContent).toBe(
      "Server down. Quiz is off.",
    );
    root.remove();
  });

  it("server up: Quiz me calls onQuiz", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const onQuiz = vi.fn();
    renderReview(
      root,
      [row(1, "a")],
      handlers({ onQuiz }),
      { sort: "name", order: "direct" },
      false,
    );
    root.querySelector<HTMLButtonElement>("button.quiz")?.click();
    expect(onQuiz).toHaveBeenCalled();
    root.remove();
  });
});
