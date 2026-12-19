import { describe, expect, it, vi } from "vitest";
import type { Track } from "../src/coreClientTypes";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import { trackHandlers } from "../src/sidepanelTracks";

function makeTrack(id: number, name: string): Track {
  return {
    id,
    name,
    deadline: "",
    priority: 0,
    status: "active",
    items: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function makeState(): PanelState {
  return {
    session: null,
    status: { kind: "idle" },
    trackScreen: { kind: "create" },
  };
}

/** Fake sender: createTrack answers track 7; createGoal is refused, so the saved track id stays in the state. */
function makeRefusingSend() {
  const send = <T>(message: PanelMessage): Promise<T> => {
    if (message.type === "panel:createTrack") {
      return Promise.resolve(makeTrack(7, message.input.name) as T);
    }
    if (message.type === "panel:createGoal") {
      return Promise.reject(new Error("goal refused"));
    }
    return Promise.reject(new Error(`unexpected message ${message.type}`));
  };
  return send;
}

const formWithGoal = {
  name: "Algebra",
  goal: "Finish chapter 1",
  deadline: "",
};

function makeHandlers(
  state: PanelState,
  send: ReturnType<typeof makeRefusingSend>,
) {
  return trackHandlers({
    state,
    send,
    draw: vi.fn(),
    openCourseGenerate: vi.fn(),
    readSource: vi.fn(() => Promise.resolve([])),
    pickFile: vi.fn(() => Promise.resolve(null)),
  });
}

describe("trackCreated panel state", () => {
  it("a created track whose goal is refused sets trackCreated with its id", async () => {
    // Arrange
    const state = makeState();
    const handlers = makeHandlers(state, makeRefusingSend());
    const { trackCreate } = handlers;
    if (trackCreate === undefined) throw new Error("trackCreate is not built");

    // Act
    await expect(trackCreate.onCreate(formWithGoal)).rejects.toThrow(
      "goal refused",
    );

    // Assert
    expect(state.trackCreated).toEqual({ trackId: 7 });
  });

  it("the next navigation to a new track form clears trackCreated", async () => {
    // Arrange
    const state = makeState();
    const handlers = makeHandlers(state, makeRefusingSend());
    const { trackCreate } = handlers;
    if (trackCreate === undefined) throw new Error("trackCreate is not built");
    await expect(trackCreate.onCreate(formWithGoal)).rejects.toThrow();
    expect(state.trackCreated).toEqual({ trackId: 7 });

    // Act
    handlers.onNewTrack();

    // Assert
    expect(state.trackCreated).toBeUndefined();
    expect(state.trackScreen).toEqual({ kind: "create" });
  });
});
