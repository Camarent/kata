import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreOfflineError } from "../src/coreClient";
import type { Goal, GoalSource, Track } from "../src/coreClientTypes";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import type { TrackDetailView } from "../src/ui/panel/trackDetail";
import { loadTrackList, loadTrackSources } from "../src/trackSources";

type Send = <T>(message: PanelMessage) => Promise<T>;

/** A fake panel sender: records each message, answers with the reply or refuses with the error. */
function fakeSend(reply: GoalSource[] | Error, calls: PanelMessage[]): Send {
  return async <T>(message: PanelMessage): Promise<T> => {
    calls.push(message);
    if (reply instanceof Error) throw reply;
    // The reply is the GoalSource list the panel:goalSources message answers with.
    return reply as T;
  };
}

function makeSource(overrides: Partial<GoalSource> = {}): GoalSource {
  return {
    id: 1,
    goal_id: 10,
    kind: "text",
    label: "Chapter 3",
    body: "",
    added_at: "2026-01-02T09:30:00Z",
    ...overrides,
  };
}

function makeView(overrides: Partial<TrackDetailView> = {}): TrackDetailView {
  return {
    name: "Algebra",
    goal: "Solve quadratics",
    deadline: "2026-12-31",
    progress: "40%",
    progressPercent: 40,
    velocity: "2 concepts a week",
    finishEarly: false,
    tooSlow: false,
    dropReason: null,
    sources: [],
    ...overrides,
  };
}

function makeState(overrides: Partial<PanelState> = {}): PanelState {
  return {
    session: null,
    status: { kind: "idle" },
    trackViews: { 7: makeView() },
    trackGoalIds: { 7: 10 },
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("loadTrackSources", () => {
  it("turns each source into a row with its ISO date part", async () => {
    const state = makeState();
    const calls: PanelMessage[] = [];
    const sources = [
      makeSource({ label: "Chapter 3", added_at: "2026-01-02T09:30:00Z" }),
      makeSource({ id: 2, label: "Notes", added_at: "2026-03-04T00:00:00Z" }),
    ];
    const draw = vi.fn();

    await loadTrackSources(state, fakeSend(sources, calls), draw, 7);

    expect(calls).toEqual([
      { type: "panel:goalSources", trackId: 7, goalId: 10 },
    ]);
    expect(state.trackViews?.[7]?.sources).toEqual([
      { label: "Chapter 3", added: "2026-01-02" },
      { label: "Notes", added: "2026-03-04" },
    ]);
    expect(state.trackSourcesError).toBeUndefined();
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("sets trackSourcesError when the sources read is refused", async () => {
    const state = makeState();
    const draw = vi.fn();

    await loadTrackSources(state, fakeSend(new Error("refused"), []), draw, 7);

    expect(state.trackSourcesError).toEqual({ trackId: 7 });
    expect(state.trackViews?.[7]?.sources).toEqual([]);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("keeps a track view replaced during the await, with the sources on top of it", async () => {
    const state = makeState();
    const reloaded = makeView({ name: "Algebra (reloaded)" });
    const sources = [makeSource({ added_at: "2026-02-03T10:00:00Z" })];
    const send: Send = async <T>(_message: PanelMessage): Promise<T> => {
      // A list reload lands while the sources are in flight.
      state.trackViews = { ...state.trackViews, 7: reloaded };
      return sources as T;
    };

    await loadTrackSources(state, send, vi.fn(), 7);

    expect(state.trackViews?.[7]?.name).toBe("Algebra (reloaded)");
    expect(state.trackViews?.[7]?.sources).toEqual([
      { label: "Chapter 3", added: "2026-02-03" },
    ]);
  });

  it("leaves the state unchanged when the track has no goal id", async () => {
    const state = makeState({ trackGoalIds: {} });
    const before = state.trackViews;
    const calls: PanelMessage[] = [];
    const draw = vi.fn();

    await loadTrackSources(state, fakeSend([makeSource()], calls), draw, 7);

    expect(calls).toEqual([]);
    expect(state.trackViews).toBe(before);
    expect(state.trackSourcesError).toBeUndefined();
    expect(draw).not.toHaveBeenCalled();
  });
});

describe("loadTrackList pace goals", () => {
  function datedGoalOf(trackId: number): Goal {
    return { ...goalOf(trackId), deadline: "2026-03-01" };
  }

  it("gives a pace entry only for the goal of an active track", async () => {
    const send: Send = async <T>(message: PanelMessage): Promise<T> => {
      if (message.type === "panel:tracks") {
        const dropped = { ...trackOf(1), status: "dropped" as const };
        const paused = { ...trackOf(2), status: "paused" as const };
        return { items: [dropped, paused, trackOf(3)], next_before_id: null } as T;
      }
      if (message.type === "panel:trackGoals") {
        return { 1: [datedGoalOf(1)], 2: [datedGoalOf(2)], 3: [datedGoalOf(3)] } as T;
      }
      throw new Error(`unexpected ${message.type}`);
    };
    const state = emptyListState();

    await loadTrackList(state, send, vi.fn());

    expect(state.paceGoals?.map((goal) => goal.name)).toEqual(["Goal 3"]);
  });

  it("leaves no pace entries when the track list is refused, even after an earlier load", async () => {
    const loaded: Send = async <T>(message: PanelMessage): Promise<T> => {
      if (message.type === "panel:tracks") {
        return { items: [trackOf(1)], next_before_id: null } as T;
      }
      return { 1: [datedGoalOf(1)] } as T;
    };
    const refused: Send = async <T>(_message: PanelMessage): Promise<T> => {
      throw new CoreOfflineError("refused");
    };
    const state = emptyListState();
    await loadTrackList(state, loaded, vi.fn());
    expect(state.paceGoals).toHaveLength(1);

    await loadTrackList(state, refused, vi.fn());

    expect(state.paceGoals).toBeUndefined();
  });
});

function trackOf(id: number): Track {
  return {
    id,
    name: `Track ${id}`,
    deadline: "2026-06-01",
    priority: id,
    status: "active",
    items: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function goalOf(trackId: number): Goal {
  return {
    id: trackId * 10,
    track_id: trackId,
    name: `Goal ${trackId}`,
    deadline: null,
    created_at: "2026-01-01T00:00:00Z",
    known: 1,
    total: 2,
    progress: 0.5,
    velocity_per_day: 0,
    pace: "ok",
    projected_finish: null,
  };
}

function emptyListState(): PanelState {
  return { session: null, status: { kind: "idle" } } as unknown as PanelState;
}

describe("loadTrackList one goals request", () => {
  it("sends one trackGoals request for three tracks and no per-track goals request", async () => {
    const calls: PanelMessage[] = [];
    const send: Send = async <T>(message: PanelMessage): Promise<T> => {
      calls.push(message);
      if (message.type === "panel:tracks") {
        return { items: [trackOf(1), trackOf(2), trackOf(3)], next_before_id: null } as T;
      }
      if (message.type === "panel:trackGoals") {
        // Track 2 has no goal: its list is empty.
        return { 1: [goalOf(1)], 2: [], 3: [goalOf(3)] } as T;
      }
      throw new Error(`unexpected ${message.type}`);
    };
    const state = emptyListState();

    await loadTrackList(state, send, vi.fn());

    const batch = calls.filter((call) => call.type === "panel:trackGoals");
    expect(batch).toEqual([{ type: "panel:trackGoals", trackIds: [1, 2, 3] }]);
    expect(calls.filter((call) => call.type === "panel:goals")).toEqual([]);
    expect(state.trackGoalIds).toEqual({ 1: 10, 3: 30 });
    expect(state.trackViews?.[1]?.goal).toBe("Goal 1");
    expect(state.trackViews?.[2]?.goal).toBe("");
    expect(state.tracks?.state).toBe("ready");
  });

  it("leaves every track without a goal and still shows the list when the goals request is refused", async () => {
    const send: Send = async <T>(message: PanelMessage): Promise<T> => {
      if (message.type === "panel:tracks") {
        return { items: [trackOf(1), trackOf(2)], next_before_id: null } as T;
      }
      throw new CoreOfflineError("refused");
    };
    const state = emptyListState();

    await loadTrackList(state, send, vi.fn());

    expect(state.trackGoalIds).toEqual({});
    expect(state.trackViews?.[1]?.goal).toBe("");
    expect(state.trackViews?.[2]?.goal).toBe("");
    expect(state.tracks?.state).toBe("ready");
  });

  it("shows the could-not-load state when the track list is refused", async () => {
    const send: Send = async <T>(_message: PanelMessage): Promise<T> => {
      throw new CoreOfflineError("refused");
    };
    const state = emptyListState();

    await loadTrackList(state, send, vi.fn());

    expect(state.tracks?.state).toBe("error");
  });
});
