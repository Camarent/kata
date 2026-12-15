import { describe, expect, it, vi } from "vitest";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import { trackHandlers } from "../src/sidepanelTracks";
import type { PickedTextFile } from "../src/sourcePickers";
import type { TrackTreeInput } from "../src/trackTree";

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
    rows: [],
    status: { kind: "idle" },
    knownBlocks: new Set(),
    trackGoalIds: { 1: 7 },
    trackScreen: { kind: "source-add", trackId: 1 },
  } as unknown as PanelState;
  const handlers = trackHandlers({
    state,
    send: send as never,
    draw: vi.fn(),
    openCourseGenerate: vi.fn(),
    readSource: () => Promise.resolve(rows),
    pickFile,
  });
  const added = () => send.mock.calls.filter(([m]) => m.type === "panel:addGoalSource");
  return { send, state, handlers, added };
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
});
