// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PanelMessage, PanelReply } from "../src/messages";
import type { PanelHandlers } from "../src/types";
import { courseHandlers } from "../src/sidepanelCourse";
import { renderCoursesAndLists } from "./helpers/coursesTabParts";
import type { PanelState } from "../src/sidepanelState";
import { renderListDetail } from "../src/ui/panel/listDetail";
import { TEXT_LIST_DETAIL } from "../src/ui/strings";

const WEEK_ONE = { id: 3, name: "Week 1", item_count: 2 };
const TWO_ITEMS = [
  { concept_id: 1, label: "Vectors", topic_label: "Algebra" },
  { concept_id: 2, label: "Matrices", topic_label: "Algebra" },
];

/** Opens Week 1 with the given panel:listItems reply, then renders the Courses tab into the document. */
async function openWeekOne(
  reply: () => Promise<PanelReply>,
): Promise<{ root: HTMLElement; state: PanelState; sendMessage: ReturnType<typeof vi.fn> }> {
  const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
    message.type === "panel:listItems" ? reply() : { ok: true },
  );
  const state: PanelState = { lists: [WEEK_ONE] };
  const { onOpenList } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
  await onOpenList("Week 1");
  const root = document.createElement("div");
  document.body.append(root);
  const handlers: PanelHandlers = {};
  root.append(renderCoursesAndLists(state, handlers));
  return { root, state, sendMessage };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("list detail items", () => {
  it("ready: Open list asks for the list items and shows one row per concept label", async () => {
    const { root, sendMessage } = await openWeekOne(async () => ({ ok: true, data: TWO_ITEMS }));
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:listItems", listId: 3 });
    const labels = [...root.querySelectorAll("li span.label")].map((el) => el.textContent);
    expect(labels).toEqual(["Vectors", "Matrices"]);
    expect(root.querySelector("p.status")).toBeNull();
    expect(root.querySelector("p.empty")).toBeNull();
  });

  it("ready: a concept label is shown as text, never as HTML", async () => {
    const { root } = await openWeekOne(async () => ({
      ok: true,
      data: [{ concept_id: 9, label: "<b>bold</b>", topic_label: "T" }],
    }));
    const label = root.querySelector("li span.label");
    expect(label?.textContent).toBe("<b>bold</b>");
    expect(label?.querySelector("b")).toBeNull();
  });

  it("empty: a list with no items shows the empty line and no rows", async () => {
    const { root } = await openWeekOne(async () => ({ ok: true, data: [] }));
    expect(root.querySelector("p.empty")?.textContent).toBe(TEXT_LIST_DETAIL[8]);
    expect(root.querySelector("li.concept")).toBeNull();
  });

  it("error: a refused items request shows the could-not-load line and no rows", async () => {
    const { root } = await openWeekOne(async () => ({ ok: false, error: "core down" }));
    expect(root.querySelector("p.status")?.textContent).toBe(TEXT_LIST_DETAIL[9]);
    expect(root.querySelector("li.concept")).toBeNull();
  });

  it("error: a rejected items request shows the could-not-load line", async () => {
    const { root } = await openWeekOne(() => Promise.reject(new Error("background reloaded")));
    expect(root.querySelector("p.status")?.textContent).toBe(TEXT_LIST_DETAIL[9]);
  });

  it("error: a list missing from the Lists section sends no request and shows the could-not-load line", async () => {
    const sendMessage = vi.fn(async (): Promise<PanelReply> => ({ ok: true, data: TWO_ITEMS }));
    const state: PanelState = { lists: [WEEK_ONE] };
    const { onOpenList } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await onOpenList("Week 9");
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesAndLists(state, {}));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(root.querySelector("p.status")?.textContent).toBe(TEXT_LIST_DETAIL[9]);
    expect(root.querySelector("li.concept")).toBeNull();
  });

  it("loading: while the items request is open the detail shows no rows and no line", async () => {
    let answer: (reply: PanelReply) => void = () => {};
    const pending = new Promise<PanelReply>((resolve) => {
      answer = resolve;
    });
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
      message.type === "panel:listItems" ? pending : { ok: true },
    );
    const state: PanelState = { lists: [WEEK_ONE] };
    const { onOpenList } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    const opening = onOpenList("Week 1");
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesAndLists(state, {}));
    expect(root.querySelector("ul.concepts")).toBeNull();
    expect(root.querySelector("p.status")).toBeNull();
    expect(root.querySelector("p.empty")).toBeNull();
    answer({ ok: true, data: TWO_ITEMS });
    await opening;
  });

  it("loading: Generate course is disabled while the list state is loading", () => {
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderListDetail({ name: "Week 1", state: "loading", concepts: [] }, { onGenerate: vi.fn() }));
    expect(root.querySelector("wa-button.generate")?.hasAttribute("disabled")).toBe(true);
  });

  it("ready: a malformed entry with no string label is dropped, not drawn as a blank row", async () => {
    const { root } = await openWeekOne(async () => ({
      ok: true,
      data: [null, { concept_id: 5, topic_label: "T" }, TWO_ITEMS[0]],
    }));
    const labels = [...root.querySelectorAll("li span.label")].map((el) => el.textContent);
    expect(labels).toEqual(["Vectors"]);
  });

  it("ready: an item without concept_id is dropped, not drawn", async () => {
    const { root } = await openWeekOne(async () => ({
      ok: true,
      data: [{ label: "Orphan", topic_label: "T" }, TWO_ITEMS[1]],
    }));
    const labels = [...root.querySelectorAll("li span.label")].map((el) => el.textContent);
    expect(labels).toEqual(["Matrices"]);
  });
});
