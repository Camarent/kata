// @ts-nocheck: fakes the chrome runtime with a bare sendMessage, as uiListItems.test.ts does.
import { afterEach, describe, expect, it, vi } from "vitest";
import { courseHandlers } from "../src/sidepanelCourse";
import { renderCoursesAndLists } from "./helpers/coursesTabParts";
import type { PanelState } from "../src/sidepanelState";
import { TEXT_COURSES_TAB, TEXT_LIST_DETAIL } from "../src/ui/strings";

const WEEK_ONE = { id: 3, name: "Week 1", item_count: 2 };
const ITEMS = [
  { concept_id: 1, label: "Vectors", topic_label: "Algebra" },
  { concept_id: 2, label: "Matrices", topic_label: "Algebra" },
];
const REMOVE = TEXT_LIST_DETAIL[4];
const DELETE = TEXT_LIST_DETAIL[3];
const BACK = TEXT_LIST_DETAIL[7];

function buttonTexts(root: HTMLElement): string[] {
  return Array.from(root.querySelectorAll("button, wa-button"), (b) => b.textContent);
}

function detailState(): PanelState {
  return { lists: [WEEK_ONE], listScreen: { name: "Week 1", items: ITEMS.map((item) => ({ ...item })) } };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("list detail: remove an item", () => {
  it("draws one Remove button per concept and calls onRemove with that row's index", () => {
    const onRemoveListItem = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesAndLists(detailState(), { onRemoveListItem, onCloseList: vi.fn() }));
    const removes = root.querySelectorAll<HTMLElement>("ul.concepts .remove");
    expect(removes.length).toBe(2);
    removes[1]?.click();
    expect(onRemoveListItem).toHaveBeenCalledWith(1);
    expect(buttonTexts(root)).toContain(BACK);
  });

  it("removeListItem sends the list id and concept id, then reloads the items", async () => {
    const sendMessage = vi.fn(async (message) => {
      if (message.type === "panel:listItems") return { ok: true, data: [ITEMS[0]] };
      return { ok: true };
    });
    const state = detailState();
    const { onRemoveListItem } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await onRemoveListItem(1);
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:removeListItem", listId: 3, conceptId: 2 });
    expect(sendMessage).toHaveBeenLastCalledWith({ type: "panel:listItems", listId: 3 });
    expect(state.listScreen?.items?.map((item) => item.concept_id)).toEqual([1]);
  });
});

describe("list detail: delete the list", () => {
  it("the Delete button opens the delete screen through onOpenListDelete", () => {
    const onOpenListDelete = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesAndLists(detailState(), { onOpenListDelete, onCloseList: vi.fn() }));
    expect(buttonTexts(root)).toContain(DELETE);
    root.querySelector<HTMLElement>("wa-button.delete")?.click();
    expect(onOpenListDelete).toHaveBeenCalledTimes(1);
  });

  it("with deleteOpen the delete screen shows its Delete and Cancel, Cancel calls onCloseListDelete", () => {
    const onCloseListDelete = vi.fn();
    const state = detailState();
    state.listScreen.deleteOpen = true;
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesAndLists(state, { onCloseListDelete, onConfirmDeleteList: vi.fn() }));
    expect(root.querySelector("section.list-delete")).not.toBeNull();
    expect(root.querySelector("section.list-detail")).toBeNull();
    root.querySelector<HTMLElement>("wa-button.cancel")?.click();
    expect(onCloseListDelete).toHaveBeenCalledTimes(1);
  });

  it("confirmDeleteList sends the list id, clears the detail and reloads the lists", async () => {
    const sendMessage = vi.fn(async (message) => {
      if (message.type === "panel:lists") return { ok: true, data: [] };
      return { ok: true };
    });
    const state = detailState();
    const { onConfirmDeleteList } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await onConfirmDeleteList();
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:deleteList", listId: 3 });
    expect(state.listScreen).toBeNull();
    expect(state.lists).toEqual([]);
  });

  it("a refused delete keeps the list open with the delete screen's error line", async () => {
    const sendMessage = vi.fn(async () => ({ ok: false, error: "refused", status: 404 }));
    const state = detailState();
    state.listScreen.deleteOpen = true;
    const draw = vi.fn();
    const { onConfirmDeleteList } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw });
    await onConfirmDeleteList();
    expect(state.listScreen?.deleteFailed).toBe(true);
    expect(draw).toHaveBeenCalled();
  });
});

describe("courses tab: list title is the open button", () => {
  it("names the list in the open button and draws no separate Open list button", () => {
    const onOpenList = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesAndLists({ courses: [], lists: [WEEK_ONE] }, { onOpenList }));
    expect(buttonTexts(root)).not.toContain(TEXT_COURSES_TAB[6]);
    root.querySelector<HTMLElement>(".lists-list button.list-title")?.click();
    expect(onOpenList).toHaveBeenCalledWith("Week 1");
  });
});
