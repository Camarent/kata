import { describe, expect, it, vi } from "vitest";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import { trackHandlers } from "../src/sidepanelTracks";
import type { TrackTreeInput } from "../src/trackTree";

const rows: TrackTreeInput[] = [
  { id: 1, label: "Ownership", topic: "Memory", area: "Rust" },
  { id: 2, label: "Borrowing", topic: "Memory", area: "Rust" },
];

/**
 * Track handlers with NO injected readSource: the production reader sends panel:readTrackSource. The fake
 * send answers that message with `rows` and the goal sources with an empty list.
 */
function setup() {
  const send = vi.fn((message: PanelMessage) => {
    if (message.type === "panel:readTrackSource") return Promise.resolve(rows);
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
  });
  const reads = () =>
    send.mock.calls.filter(([m]) => m.type === "panel:readTrackSource");
  const added = () =>
    send.mock.calls.filter(([m]) => m.type === "panel:addGoalSource");
  return { send, state, handlers, reads, added };
}

describe("production source read", () => {
  it("a pasted source opens the confirm screen with the rows the core route returns", async () => {
    const { state, handlers } = setup();
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() =>
      expect(state.trackScreen?.kind).toBe("source-confirm"),
    );
    expect(state.trackScreen).toMatchObject({
      kind: "source-confirm",
      trackId: 1,
      failed: false,
      tree: [
        {
          area: "Rust",
          topics: [
            {
              topic: "Memory",
              concepts: [
                { id: 1, label: "Ownership" },
                { id: 2, label: "Borrowing" },
              ],
            },
          ],
        },
      ],
    });
  });

  it("the read sends panel:readTrackSource with the track id and the pasted text", async () => {
    const { state, handlers, reads } = setup();
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() =>
      expect(state.trackScreen?.kind).toBe("source-confirm"),
    );
    expect(reads()).toEqual([
      [{ type: "panel:readTrackSource", trackId: 1, body: "my notes" }],
    ]);
  });

  it("a 40000-character paste is cut to 30000 characters before the read is sent", async () => {
    const { state, handlers, reads } = setup();
    const text = "a".repeat(40000);
    handlers.sourceAdd?.onAddSource(text);
    await vi.waitFor(() =>
      expect(state.trackScreen?.kind).toBe("source-confirm"),
    );
    const sent = reads();
    expect(sent).toHaveLength(1);
    const [message] = sent[0] ?? [];
    expect(message).toMatchObject({
      type: "panel:readTrackSource",
      trackId: 1,
    });
    expect((message as { body: string }).body).toHaveLength(30000);
  });

  it("Add to track sends both concept ids from the read rows", async () => {
    const { state, handlers, added } = setup();
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() =>
      expect(state.trackScreen?.kind).toBe("source-confirm"),
    );
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    expect(added()[0]?.[0]).toEqual({
      type: "panel:addGoalSource",
      trackId: 1,
      goalId: 7,
      input: {
        kind: "text",
        label: "my notes",
        body: "my notes",
        concept_ids: [1, 2],
      },
    });
  });
});
