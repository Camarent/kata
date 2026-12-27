import { describe, expect, it, vi } from "vitest";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import { trackHandlers } from "../src/sidepanelTracks";
import type { PickedTextFile } from "../src/sourcePickers";
import type { TrackTreeInput } from "../src/trackTree";
import { renderTracksView } from "../src/trackViews";
import { leftOutText, refusalText } from "../src/ui/failureMessages";
import { SOURCE_ADD_NO_GOAL } from "../src/ui/strings";

const rows: TrackTreeInput[] = [{ id: 1, label: "Ownership", topic: "Memory", area: "Rust" }];
const page = { url: "https://example.org/notes/borrow?utm=1#top", text: "Borrowing is lending." };

/** Track handlers on a fake state with an open add-source screen; `pickFile` and the page read are fakes. */
function setup(pickFile: () => Promise<PickedTextFile | null>) {
  const send = vi.fn((message: PanelMessage) => {
    if (message.type === "panel:pagePick") return Promise.resolve(page);
    return Promise.resolve(message.type === "panel:goalSources" ? [] : {});
  });
  const state = {
    session: null,
    status: { kind: "idle" },
    trackGoalIds: { 1: 7 },
    trackScreen: { kind: "source-add", trackId: 1 },
  } as unknown as PanelState;
  const draw = vi.fn();
  const handlers = trackHandlers({
    state,
    send: send as never,
    draw,
    openCourseGenerate: vi.fn(),
    readSource: () => Promise.resolve(rows),
    pickFile,
  });
  const added = () => send.mock.calls.filter(([m]) => m.type === "panel:addGoalSource");
  const screenText = () => renderTracksView(state, handlers as never).textContent;
  return { send, state, handlers, added, draw, screenText };
}

describe("add-source file and page wiring", () => {
  it("a chosen file reaches the confirm screen and Add to track sends kind file with its name and text", async () => {
    const { send, state, handlers, added } = setup(() =>
      Promise.resolve({ name: "notes.md", text: "# Ownership\nEach value has one owner." }),
    );
    handlers.sourceAdd?.onChooseFile();
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    expect(state.trackScreen).toMatchObject({ sourceKind: "file", label: "notes.md" });
    expect(added()).toHaveLength(0);
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    expect(send).toHaveBeenCalledWith({
      type: "panel:addGoalSource",
      trackId: 1,
      goalId: 7,
      input: {
        kind: "file",
        label: "notes.md",
        body: "# Ownership\nEach value has one owner.",
        concept_ids: [1],
      },
    });
  });

  it("a page pick reaches the confirm screen and sends kind page with host and path as label", async () => {
    const { send, state, handlers, added } = setup(() => Promise.reject(new Error("unused")));
    handlers.sourceAdd?.onUsePage();
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    expect(send).toHaveBeenCalledWith({
      type: "panel:addGoalSource",
      trackId: 1,
      goalId: 7,
      input: { kind: "page", label: "example.org/notes/borrow", body: page.text, concept_ids: [1] },
    });
  });

  it("a cancelled pick changes nothing and sends nothing", async () => {
    const pickFile = vi.fn(() => Promise.resolve(null));
    const { send, state, handlers } = setup(pickFile);
    handlers.sourceAdd?.onChooseFile();
    await vi.waitFor(() => expect(pickFile).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(state.sourceAddStatus).toBeUndefined());
    expect(state.trackScreen).toEqual({ kind: "source-add", trackId: 1 });
    expect(send.mock.calls.filter(([m]) => m.type === "panel:addGoalSource")).toHaveLength(0);
  });

  it("an oversize file shows failed and sends nothing", async () => {
    const { send, state, handlers } = setup(() => Promise.reject(new Error("too large")));
    handlers.sourceAdd?.onChooseFile();
    await vi.waitFor(() => expect(state.sourceAddStatus).toBe("failed"));
    expect(state.trackScreen).toEqual({ kind: "source-add", trackId: 1 });
    expect(send.mock.calls.filter(([m]) => m.type === "panel:addGoalSource")).toHaveLength(0);
  });

  it("a rejected page read shows failed and sends nothing", async () => {
    const { send, state, handlers } = setup(() => Promise.reject(new Error("unused")));
    send.mockImplementation((message: PanelMessage) =>
      message.type === "panel:pagePick" ? Promise.reject(new Error("no active tab")) : Promise.resolve({}),
    );
    handlers.sourceAdd?.onUsePage();
    await vi.waitFor(() => expect(state.sourceAddStatus).toBe("failed"));
    expect(state.trackScreen).toEqual({ kind: "source-add", trackId: 1 });
    expect(send.mock.calls.filter(([m]) => m.type === "panel:addGoalSource")).toHaveLength(0);
  });

  it("a second Choose file click while the chooser runs opens the chooser once", async () => {
    const pickFile = vi.fn(() => new Promise<PickedTextFile | null>(() => {}));
    const { handlers } = setup(pickFile);
    handlers.sourceAdd?.onChooseFile();
    handlers.sourceAdd?.onChooseFile();
    await vi.waitFor(() => expect(pickFile).toHaveBeenCalledTimes(1));
    expect(pickFile).toHaveBeenCalledTimes(1);
  });

  it("pasted text still sends kind text with its first line as label", async () => {
    const { send, state, handlers, added } = setup(() => Promise.resolve(null));
    handlers.sourceAdd?.onAddSource("first line\nsecond line");
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    expect(send).toHaveBeenCalledWith({
      type: "panel:addGoalSource",
      trackId: 1,
      goalId: 7,
      input: { kind: "text", label: "first line", body: "first line\nsecond line", concept_ids: [1] },
    });
  });

  it("a refused page shows its refusal text with the failed line, opens no confirm screen and sends nothing", async () => {
    const { send, state, handlers, added } = setup(() => Promise.reject(new Error("unused")));
    send.mockImplementation((message: PanelMessage) =>
      message.type === "panel:pagePick" ? Promise.resolve({ refusal: "browser_page" }) : Promise.resolve({}),
    );
    handlers.sourceAdd?.onUsePage();
    await vi.waitFor(() => expect(state.sourceAddStatus).toBe("failed"));
    expect(state.trackScreen).toMatchObject({ kind: "source-add", trackId: 1, reason: refusalText("browser_page") });
    expect(added()).toHaveLength(0);
  });

  it("a page with secret parts left out shows the count on the confirm screen and can still be added", async () => {
    const { send, state, handlers, added, screenText } = setup(() => Promise.reject(new Error("unused")));
    send.mockImplementation((message: PanelMessage) =>
      message.type === "panel:pagePick"
        ? Promise.resolve({ ...page, secretBlocks: 2 })
        : Promise.resolve(message.type === "panel:goalSources" ? [] : {}),
    );
    handlers.sourceAdd?.onUsePage();
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    expect(screenText()).toContain(leftOutText("secretBlocks", 2));
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(added()).toHaveLength(1));
  });

  it("leaving the confirm screen drops the left-out count", async () => {
    const { send, state, handlers, screenText } = setup(() => Promise.reject(new Error("unused")));
    send.mockImplementation((message: PanelMessage) =>
      Promise.resolve(message.type === "panel:pagePick" ? { ...page, secretBlocks: 2 } : {}),
    );
    handlers.sourceAdd?.onUsePage();
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onCancel();
    expect(state.trackScreen).toEqual({ kind: "source-add", trackId: 1 });
    expect(screenText()).not.toContain(leftOutText("secretBlocks", 2));
  });

  it("pasting on a track with no goal after a refused page drops the refusal text and shows failed", async () => {
    const { send, state, handlers, added } = setup(() => Promise.reject(new Error("unused")));
    send.mockImplementation((message: PanelMessage) =>
      message.type === "panel:pagePick" ? Promise.resolve({ refusal: "pdf" }) : Promise.resolve({}),
    );
    handlers.sourceAdd?.onUsePage();
    await vi.waitFor(() => expect(state.sourceAddStatus).toBe("failed"));
    state.trackGoalIds = {};
    state.sourceAddStatus = undefined;
    handlers.sourceAdd?.onAddSource("pasted text");
    await vi.waitFor(() => expect(state.sourceAddStatus).toBe("failed"));
    expect(state.trackScreen).toEqual({ kind: "source-add", trackId: 1, reason: SOURCE_ADD_NO_GOAL });
    expect(added()).toHaveLength(0);
  });

  it("adding a source on a track with no goal shows the no-goal reason line and sends nothing", async () => {
    const { state, handlers, added, screenText } = setup(() => Promise.resolve(null));
    state.trackGoalIds = {};
    handlers.sourceAdd?.onAddSource("pasted text");
    await vi.waitFor(() => expect(state.sourceAddStatus).toBe("failed"));
    expect(screenText()).toContain(SOURCE_ADD_NO_GOAL);
    expect(added()).toHaveLength(0);
  });

  it("picking again clears the earlier refusal text", async () => {
    const { send, state, handlers, draw, screenText } = setup(() => Promise.reject(new Error("unused")));
    send.mockImplementation((message: PanelMessage) =>
      message.type === "panel:pagePick" ? Promise.resolve({ refusal: "pdf" }) : Promise.resolve({}),
    );
    handlers.sourceAdd?.onUsePage();
    await vi.waitFor(() => expect(state.sourceAddStatus).toBe("failed"));
    expect(screenText()).toContain(refusalText("pdf"));
    draw.mockClear();
    send.mockImplementation(() => new Promise(() => {}));
    handlers.sourceAdd?.onUsePage();
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(state.trackScreen).toEqual({ kind: "source-add", trackId: 1 });
    // The read is still pending: the screen is redrawn without the old refusal text.
    expect(draw).toHaveBeenCalled();
    expect(screenText()).not.toContain(refusalText("pdf"));
  });
});
