import { describe, expect, it, vi } from "vitest";
import type { Goal, Track } from "../src/coreClientTypes";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import { trackCreateHandlers } from "../src/sidepanelTracks";
import { FIRST_RUN_STORAGE_KEY, loadFirstRun, type FirstRunRecord } from "../src/firstRun";
import type { StorageArea } from "../src/tokenStore";

const TRACK_ID = 7;

/** In-memory local storage: a real StorageArea with no browser behind it. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>(Object.entries(initial));
  return {
    values,
    async get(key: string): Promise<Record<string, unknown>> {
      return values.has(key) ? { [key]: values.get(key) } : {};
    },
    async set(items: Record<string, unknown>): Promise<void> {
      for (const [key, value] of Object.entries(items)) values.set(key, value);
    },
    async remove(key: string): Promise<void> {
      values.delete(key);
    },
  };
}

/** A first-run record with no step done yet, as startFirstRun stores it. */
const EMPTY_FIRST_RUN: FirstRunRecord = {
  steps: { goal: false, model: false, firstPage: false },
  skipped: false,
};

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

function makeGoal(trackId: number, name: string): Goal {
  return {
    id: 1,
    track_id: trackId,
    name,
    deadline: null,
    created_at: "2026-01-01T00:00:00Z",
    known: 0,
    total: 0,
    progress: 0,
    velocity_per_day: 0,
    pace: "no_deadline",
    projected_finish: null,
  };
}

function makeState(overrides: Partial<PanelState> = {}): PanelState {
  return {
    session: null,
    status: { kind: "idle" },
    trackScreen: { kind: "create" },
    ...overrides,
  };
}

/**
 * Fake panel sender: records each message and answers createTrack with a track; createGoal answers
 * with a goal, or is refused while `refuseGoal` is set.
 */
function makeSend(refuseGoal: { value: boolean }) {
  const sent: PanelMessage[] = [];
  const send = <T>(message: PanelMessage): Promise<T> => {
    sent.push(message);
    if (message.type === "panel:createTrack") {
      // The fake answers each message with the reply type the caller asked for.
      return Promise.resolve(makeTrack(TRACK_ID, message.input.name) as T);
    }
    if (message.type === "panel:createGoal") {
      if (refuseGoal.value) return Promise.reject(new Error("goal refused"));
      return Promise.resolve(
        makeGoal(message.trackId, message.input.name) as T,
      );
    }
    return Promise.reject(new Error(`unexpected message ${message.type}`));
  };
  return { sent, send };
}

const formWithGoal = {
  name: "Algebra",
  goal: "Finish chapter 1",
  deadline: "",
};

describe("track create resume marker", () => {
  it("keeps the saved track id when the goal is refused", async () => {
    // Arrange
    const refuse = { value: true };
    const { send } = makeSend(refuse);
    const state = makeState();
    const handlers = trackCreateHandlers({
      state,
      send,
      loadTracks: vi.fn(() => Promise.resolve()),
      onCancel: vi.fn(),
    });

    // Act
    const attempt = handlers.onCreate(formWithGoal);

    // Assert
    await expect(attempt).rejects.toThrow("goal refused");
    expect(state.trackCreated).toEqual({ trackId: 7 });
  });

  it("retry after a refused goal sends only the goal for the saved track", async () => {
    // Arrange
    const refuse = { value: true };
    const { sent, send } = makeSend(refuse);
    const state = makeState();
    const loadTracks = vi.fn(() => Promise.resolve());
    const handlers = trackCreateHandlers({
      state,
      send,
      loadTracks,
      onCancel: vi.fn(),
    });
    await expect(handlers.onCreate(formWithGoal)).rejects.toThrow();
    refuse.value = false;
    sent.length = 0;

    // Act
    await handlers.onCreate(formWithGoal);

    // Assert
    expect(sent.map((message) => message.type)).toEqual(["panel:createGoal"]);
    expect(sent[0]).toMatchObject({
      type: "panel:createGoal",
      trackId: TRACK_ID,
    });
  });

  it("clears the marker, the screen and reloads the list once on success", async () => {
    // Arrange
    const refuse = { value: false };
    const { send } = makeSend(refuse);
    const state = makeState();
    const loadTracks = vi.fn(() => Promise.resolve());
    const handlers = trackCreateHandlers({
      state,
      send,
      loadTracks,
      onCancel: vi.fn(),
    });

    // Act
    await handlers.onCreate(formWithGoal);

    // Assert
    expect(state.trackCreated).toBeUndefined();
    expect(state.trackScreen).toBeNull();
    expect(loadTracks).toHaveBeenCalledTimes(1);
  });

  it("cancel clears the resume marker and leaves the form", () => {
    // Arrange
    const refuse = { value: true };
    const { send } = makeSend(refuse);
    const state = makeState({ trackCreated: { trackId: TRACK_ID } });
    const onCancel = vi.fn();
    const handlers = trackCreateHandlers({
      state,
      send,
      loadTracks: vi.fn(() => Promise.resolve()),
      onCancel,
    });

    // Act
    handlers.onCancel();

    // Assert
    expect(state.trackCreated).toBeUndefined();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("track create first-run goal step", () => {
  it("marks the goal step when the goal is saved with a date during a first run", async () => {
    // Arrange
    const refuse = { value: false };
    const { send } = makeSend(refuse);
    const area = memoryArea({ [FIRST_RUN_STORAGE_KEY]: EMPTY_FIRST_RUN });
    const state = makeState({ firstRun: EMPTY_FIRST_RUN });
    const handlers = trackCreateHandlers({
      state,
      send,
      loadTracks: vi.fn(() => Promise.resolve()),
      onCancel: vi.fn(),
      area,
    });

    // Act
    await handlers.onCreate({ ...formWithGoal, deadline: "2027-03-01" });

    // Assert
    expect((await loadFirstRun(area))?.steps.goal).toBe(true);
    expect(state.firstRun?.steps.goal).toBe(true);
  });

  it("persists nothing when the form has no date", async () => {
    // Arrange
    const refuse = { value: false };
    const { send } = makeSend(refuse);
    const area = memoryArea({ [FIRST_RUN_STORAGE_KEY]: EMPTY_FIRST_RUN });
    const state = makeState({ firstRun: EMPTY_FIRST_RUN });
    const handlers = trackCreateHandlers({
      state,
      send,
      loadTracks: vi.fn(() => Promise.resolve()),
      onCancel: vi.fn(),
      area,
    });

    // Act
    await handlers.onCreate(formWithGoal);

    // Assert
    expect(await loadFirstRun(area)).toEqual(EMPTY_FIRST_RUN);
    expect(state.firstRun).toEqual(EMPTY_FIRST_RUN);
  });

  it("leaves the stored record unchanged when the goal with a date is refused", async () => {
    // Arrange
    const refuse = { value: true };
    const { send } = makeSend(refuse);
    const area = memoryArea({ [FIRST_RUN_STORAGE_KEY]: EMPTY_FIRST_RUN });
    const state = makeState({ firstRun: EMPTY_FIRST_RUN });
    const handlers = trackCreateHandlers({
      state,
      send,
      loadTracks: vi.fn(() => Promise.resolve()),
      onCancel: vi.fn(),
      area,
    });

    // Act
    await expect(handlers.onCreate({ ...formWithGoal, deadline: "2027-03-01" })).rejects.toThrow("goal refused");

    // Assert
    expect(await loadFirstRun(area)).toEqual(EMPTY_FIRST_RUN);
    expect(state.firstRun).toEqual(EMPTY_FIRST_RUN);
  });
});
