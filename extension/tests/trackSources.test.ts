import { afterEach, describe, expect, it, vi } from "vitest";
import type { GoalSource } from "../src/coreClientTypes";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import type { TrackDetailView } from "../src/ui/panel/trackDetail";
import { loadTrackSources } from "../src/trackSources";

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
    rows: [],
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
