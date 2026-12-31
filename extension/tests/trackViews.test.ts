// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Goal, Track } from "../src/coreClientTypes";
import type { PanelState } from "../src/sidepanelState";
import type { TrackDetailView } from "../src/ui/panel/trackDetail";
import type { PanelHandlers } from "../src/types";
import { renderTracksView, trackDetailView, trackRowView } from "../src/trackViews";
import { trackHandlers } from "../src/sidepanelTracks";

function makeTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 7,
    name: "Algebra",
    deadline: "2026-12-31",
    priority: 2,
    status: "active",
    items: [],
    created_at: "2026-01-02",
    updated_at: "2026-01-03",
    ...overrides,
  };
}

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    id: 10,
    track_id: 7,
    name: "Solve quadratics",
    deadline: "2026-06-30",
    created_at: "2026-01-02",
    known: 2,
    total: 4,
    progress: 0.5,
    velocity_per_day: 0.1,
    pace: "ok",
    projected_finish: null,
    ...overrides,
  };
}

function makeView(overrides: Partial<TrackDetailView> = {}): TrackDetailView {
  return {
    name: "Algebra",
    goal: "Solve quadratics",
    deadline: "2026-06-30",
    progress: "50%",
    progressPercent: 50,
    velocity: "0.7 concepts a week",
    finishEarly: false,
    tooSlow: false,
    dropReason: null,
    sources: [{ label: "Chapter 3", added: "2026-01-02" }],
    ...overrides,
  };
}

function makeState(overrides: Partial<PanelState> = {}): PanelState {
  return {
    session: null,
    status: { kind: "idle" },
    trackScreen: { kind: "detail", trackId: 7 },
    trackViews: { 7: makeView() },
    ...overrides,
  };
}

function detailHandlers(): PanelHandlers {
  // Every detail action is a no-op spy; the tests only read what the screen draws.
  return {
    trackDetail: {
      onBack: vi.fn(),
      onAddSource: vi.fn(),
      onCreateList: vi.fn(),
      onQuiz: vi.fn(),
      onGenerateCourse: vi.fn(),
      onExamEntry: vi.fn(),
    },
  };
}

/** The track detail section: the root itself when routeScreen returns it, else its descendant. */
function detailSection(root: HTMLElement): Element | null {
  return root.matches(".track-detail")
    ? root
    : root.querySelector(".track-detail");
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("trackDetailView", () => {
  it("fills the goal fields from the first goal", () => {
    const view = trackDetailView(makeTrack(), makeGoal());

    expect(view.name).toBe("Algebra");
    expect(view.goal).toBe("Solve quadratics");
    expect(view.deadline).toBe("2026-06-30");
    expect(view.progress).toBe("50%");
    expect(view.progressPercent).toBe(50);
    expect(view.finishEarly).toBe(false);
    expect(view.sources).toEqual([]);
  });

  it("falls back to the track deadline and empty goal fields without a goal", () => {
    const view = trackDetailView(makeTrack());

    expect(view.goal).toBe("");
    expect(view.deadline).toBe("2026-12-31");
    expect(view.progress).toBe("");
    expect(view.progressPercent).toBeNull();
    expect(view.velocity).toBe("");
    expect(view.finishEarly).toBe(false);
    expect(view.tooSlow).toBe(false);
  });

  it("makes no early or late claim while the goal has no progress", () => {
    const fast = trackDetailView(makeTrack(), makeGoal({ progress: 0, pace: "fast" }));
    const slow = trackDetailView(makeTrack(), makeGoal({ progress: 0, pace: "slow" }));

    expect(fast.finishEarly).toBe(false);
    expect(fast.tooSlow).toBe(false);
    expect(slow.finishEarly).toBe(false);
    expect(slow.tooSlow).toBe(false);
  });

  it("keeps the early and late claims once the goal has progress", () => {
    const fast = trackDetailView(makeTrack(), makeGoal({ progress: 0.5, pace: "fast" }));
    const slow = trackDetailView(makeTrack(), makeGoal({ progress: 0.5, pace: "slow" }));

    expect(fast.finishEarly).toBe(true);
    expect(fast.tooSlow).toBe(false);
    expect(slow.finishEarly).toBe(false);
    expect(slow.tooSlow).toBe(true);
  });
});

describe("trackRowView", () => {
  it("makes no late claim while the goal has no progress", () => {
    const row = trackRowView(makeTrack(), makeGoal({ progress: 0, pace: "slow" }));

    expect(row.tooSlow).toBe(false);
  });

  it("keeps the late claim once the goal has progress", () => {
    const row = trackRowView(makeTrack(), makeGoal({ progress: 0.5, pace: "slow" }));

    expect(row.tooSlow).toBe(true);
  });
});

describe("renderTracksView", () => {
  it("draws the detail in the ready state when the track view is loaded", () => {
    const root = renderTracksView(makeState(), detailHandlers());

    expect(detailSection(root)?.getAttribute("data-state")).toBe("ready");
    expect(root.querySelector(".error")).toBeNull();
    expect(root.textContent).toContain("Chapter 3");
  });

  it("draws the could-not-load state when the sources read was refused", () => {
    const root = renderTracksView(
      makeState({ trackSourcesError: { trackId: 7 } }),
      detailHandlers(),
    );

    expect(detailSection(root)?.getAttribute("data-state")).toBe("error");
    expect(root.querySelector(".error")).not.toBeNull();
  });

  it("passes the add-source status through to the source-add screen", () => {
    const sourceAdd = {
      onPasteText: vi.fn(),
      onChooseFile: vi.fn(),
      onUsePage: vi.fn(),
      onAddSource: vi.fn(),
      onCancel: vi.fn(),
    };
    const sourceAddState = (status?: "idle" | "failed") =>
      makeState({
        trackScreen: { kind: "source-add", trackId: 7 },
        ...(status === undefined ? {} : { sourceAddStatus: status }),
      });

    const failed = renderTracksView(sourceAddState("failed"), { sourceAdd });
    expect(failed.querySelector("section.source-add .status.error")).not.toBeNull();

    const unset = renderTracksView(sourceAddState(), { sourceAdd });
    expect(unset.querySelector("section.source-add .status.error")).toBeNull();
  });
});

describe("track quiz close", () => {
  it("finishing a track quiz run returns the track screen to its detail even off the Tracks tab", () => {
    const state = {
      tab: "library",
      trackScreen: { kind: "quiz", trackId: 4 },
      reviewQuiz: { status: "ready", scope: { kind: "track", trackId: 4 } },
    };
    const handlers = trackHandlers({ state, send: vi.fn(), draw: vi.fn(), openCourseGenerate: vi.fn() });
    handlers.quizRun.onFinish();
    expect(state.reviewQuiz).toBeNull();
    expect(state.trackScreen).toEqual({ kind: "detail", trackId: 4 });
  });
});
