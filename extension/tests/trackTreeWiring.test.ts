import { describe, expect, it, vi } from "vitest";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import { trackHandlers } from "../src/sidepanelTracks";
import type { TrackTreeInput } from "../src/trackTree";

const rows: TrackTreeInput[] = [
  { id: 1, label: "Ownership", topic: "Memory", area: "Rust" },
  { id: 2, label: "Borrowing", topic: "Memory", area: "Rust" },
  { id: 3, label: "Traits", topic: "Types", area: "Rust" },
];

/** Track handlers on a fake state with an open add-source screen and a reader that returns `rows`. */
function setup(readSource: (trackId: number, body: string) => Promise<readonly TrackTreeInput[]> = () => Promise.resolve(rows)) {
  const send = vi.fn((message: PanelMessage) => Promise.resolve(message.type === "panel:goalSources" ? [] : {}));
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
    readSource,
  });
  const added = () => send.mock.calls.filter(([m]) => m.type === "panel:addGoalSource");
  return { send, state, handlers, added };
}

describe("track tree wiring", () => {
  it("submitting the add-source text opens the confirm tree and sends no addGoalSource", async () => {
    const { state, handlers, added } = setup();
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    expect(added()).toHaveLength(0);
  });

  it("Add to track sends only the concept ids left after Remove", async () => {
    const { send, state, handlers, added } = setup();
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onRemove({ level: "topic", area: "Rust", topic: "Types" });
    handlers.sourceConfirm?.onRemove({ level: "concept", area: "Rust", topic: "Memory", conceptId: 2 });
    expect(added()).toHaveLength(0);
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    expect(send).toHaveBeenCalledWith({
      type: "panel:addGoalSource",
      trackId: 1,
      goalId: 7,
      input: { kind: "text", label: "my notes", body: "my notes", concept_ids: [1] },
    });
    await vi.waitFor(() => expect(state.trackScreen).toEqual({ kind: "detail", trackId: 1 }));
  });

  it("Add to track with every concept removed sends the text with no concept_ids key", async () => {
    const { state, handlers, added } = setup();
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onRemove({ level: "area", area: "Rust" });
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    expect(added()[0]?.[0]).toEqual({
      type: "panel:addGoalSource",
      trackId: 1,
      goalId: 7,
      input: { kind: "text", label: "my notes", body: "my notes" },
    });
    expect(added()[0]?.[0]).not.toHaveProperty("input.concept_ids");
  });

  it("Add to track on an empty tree with pasted text sends the text once and reloads the sources", async () => {
    const { send, state, handlers, added } = setup(() => Promise.resolve([]));
    // The sources reload needs a detail view for the track; loadTrackSources returns early without one.
    Object.assign(state, { trackViews: { 1: {} } });
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onAddToTrack();
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(state.trackScreen).toEqual({ kind: "detail", trackId: 1 }));
    expect(added()).toHaveLength(1);
    expect(send).toHaveBeenCalledWith({
      type: "panel:addGoalSource",
      trackId: 1,
      goalId: 7,
      input: { kind: "text", label: "my notes", body: "my notes" },
    });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "panel:goalSources", trackId: 1 }));
  });

  it("Cancel sends none and returns to the add-source screen", async () => {
    const { state, handlers, added } = setup();
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onRemove({ level: "area", area: "Rust" });
    handlers.sourceConfirm?.onCancel();
    expect(added()).toHaveLength(0);
    expect(state.trackScreen).toEqual({ kind: "source-add", trackId: 1 });
  });

  it("a failed read opens the confirm screen with the failed line and sends nothing", async () => {
    const { state, handlers, added } = setup(() => Promise.reject(new Error("no")));
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(state.trackScreen).toMatchObject({ kind: "source-confirm", failed: true }));
    expect(added()).toHaveLength(0);
  });
});
