// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PanelMessage, PanelReply } from "../src/messages";
import type { PanelHandlers } from "../src/types";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { TokenStore } from "../src/tokenStore";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import { buildPanelHandlers } from "../src/sidepanelHandlers";
import { courseHandlers } from "../src/sidepanelCourse";
import { renderCoursesView } from "../src/sidepanelCoursesView";
import type { PanelState } from "../src/sidepanelState";
import { TEXT_LIST_EDIT } from "../src/ui/strings";

const WEEK_ONE = { id: 3, name: "Week 1", item_count: 2 };
const TWO_ITEMS = [
  { concept_id: 1, label: "Vectors", topic_label: "Algebra" },
  { concept_id: 2, label: "Matrices", topic_label: "Algebra" },
];

/** A panel with the course and list handlers; `reply` answers each panel message by its type. */
function listPanel(reply: (message: PanelMessage) => PanelReply) {
  const sendMessage = vi.fn(async (message: PanelMessage) => reply(message));
  const state: PanelState = { lists: [{ ...WEEK_ONE }] };
  const draw = vi.fn();
  const handlers = courseHandlers({ api: { runtime: { sendMessage } }, state, draw });
  return { sendMessage, state, draw, handlers };
}

/** Renders the Courses tab into a fresh element in the document; the caller passes the handlers the screen uses. */
function render(state: PanelState, handlers: PanelHandlers = {}): HTMLElement {
  const root = document.createElement("div");
  document.body.append(root);
  root.append(renderCoursesView(state, handlers));
  return root;
}

/** Answers the list messages the rename and count tests need; any other message is accepted. */
function listReply(overrides: Partial<Record<PanelMessage["type"], PanelReply>>) {
  return (message: PanelMessage): PanelReply =>
    overrides[message.type] ?? (message.type === "panel:listItems" ? { ok: true, data: TWO_ITEMS } : { ok: true });
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("list rename screen", () => {
  it("the list detail shows Rename, and Rename opens the list-edit screen with the current name", async () => {
    const { state, handlers } = listPanel(listReply({}));
    await handlers.onOpenList("Week 1");
    render(state, handlers).querySelector<HTMLElement>("wa-button.rename")?.click();
    expect(state.listScreen?.rename).toEqual({ name: "Week 1", error: null });
    const root = render(state, handlers);
    expect(root.querySelector("section.list-edit")).not.toBeNull();
    expect(root.querySelector("section.list-detail")).toBeNull();
  });

  it("Save sends panel:renameList, then the detail title and the Lists section show the new name", async () => {
    const { sendMessage, state, handlers } = listPanel(
      listReply({ "panel:lists": { ok: true, data: [{ ...WEEK_ONE, name: "Week 2" }] } }),
    );
    await handlers.onOpenList("Week 1");
    handlers.onOpenListRename();
    await handlers.onRenameList("Week 2");
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:renameList", listId: 3, name: "Week 2" });
    expect(render(state, handlers).querySelector("h3.list-name")?.textContent).toBe("Week 2");
    handlers.onCloseList();
    expect(state.lists.map((list) => list.name)).toEqual(["Week 2"]);
    expect(render(state, handlers).textContent).toContain("Week 2");
  });

  it("a 409 shows the duplicate line and keeps the typed name on the screen", async () => {
    const { state, handlers } = listPanel(
      listReply({ "panel:renameList": { ok: false, status: 409, error: "duplicate" } }),
    );
    await handlers.onOpenList("Week 1");
    handlers.onOpenListRename();
    await handlers.onRenameList("Taken");
    expect(state.listScreen?.rename).toEqual({ name: "Taken", error: "duplicate" });
    expect(state.listScreen?.name).toBe("Week 1");
    const root = render(state, handlers);
    expect(root.querySelector("section.list-edit p.error")?.textContent).toBe(TEXT_LIST_EDIT[4]);
  });

  it("any other refused save shows the could-not-save line and keeps the typed name", async () => {
    const { state, handlers } = listPanel(
      listReply({ "panel:renameList": { ok: false, status: 500, error: "core down" } }),
    );
    await handlers.onOpenList("Week 1");
    handlers.onOpenListRename();
    await handlers.onRenameList("Week 9");
    expect(state.listScreen?.rename).toEqual({ name: "Week 9", error: "save" });
    expect(render(state, handlers).querySelector("section.list-edit p.error")?.textContent).toBe(TEXT_LIST_EDIT[3]);
  });

  it("Cancel returns to the list detail and sends no rename", async () => {
    const { sendMessage, state, handlers } = listPanel(listReply({}));
    await handlers.onOpenList("Week 1");
    handlers.onOpenListRename();
    handlers.onCloseListRename();
    expect(state.listScreen?.rename).toBeNull();
    expect(render(state, handlers).querySelector("section.list-detail")).not.toBeNull();
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "panel:renameList" }));
  });
});

describe("list counts", () => {
  it("removing a concept reloads the Lists section, so its count drops by one", async () => {
    const { state, handlers } = listPanel(
      listReply({ "panel:lists": { ok: true, data: [{ ...WEEK_ONE, item_count: 1 }] } }),
    );
    await handlers.onOpenList("Week 1");
    handlers.onCloseList();
    expect(render(state, handlers).querySelector("span.list-count")?.textContent).toBe("2");
    await handlers.onOpenList("Week 1");
    await handlers.onRemoveListItem(0);
    handlers.onCloseList();
    expect(state.lists[0].item_count).toBe(1);
    expect(render(state, handlers).querySelector("span.list-count")?.textContent).toBe("1");
  });
});

describe("Courses tab reload", () => {
  it("opening the Courses tab reloads the lists and the courses, so counts changed on another page are right", async () => {
    const sendMessage = vi.fn((message: PanelMessage): Promise<PanelReply> =>
      Promise.resolve(
        message.type === "panel:lists"
          ? { ok: true, data: [{ ...WEEK_ONE, item_count: 5 }] }
          : message.type === "panel:courses"
            ? { ok: true, data: { items: [] } }
            : { ok: true },
      ),
    );
    const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
    const state: PanelState = { session: null, status: { kind: "idle" }, lists: [{ ...WEEK_ONE }] };
    const handlers = buildPanelHandlers({
      api,
      state,
      tokens: {} as unknown as TokenStore,
      draw: vi.fn(),
      send: (message: PanelMessage) => sendMessage(message).then((reply) => reply.data),
      examMode: { handlers: {}, loadExamMode: () => Promise.resolve(), endInFlight: () => false } as unknown as ExamModeWiring,
    });
    await handlers.onTab("courses");
    const types = sendMessage.mock.calls.map(([message]) => message.type);
    expect(types).toContain("panel:courses");
    expect(types).toContain("panel:lists");
    expect(state.lists[0].item_count).toBe(5);
  });
});
