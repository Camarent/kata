// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trackHandlers } from "../src/sidepanelTracks";
import { renderTrackDetail, type TrackDetailView } from "../src/ui/panel/trackDetail";
import { renderTracksView, trackDetailView } from "../src/trackViews";
import { PIN_TEXT, TRACK_DELETE_TEXT } from "../src/ui/strings";

/** Undo window of the delete-track screen; the test advances past it. */
const WINDOW_MS = 3000;

const track: TrackDetailView = {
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
};

function detailHandlers() {
  return {
    onBack: vi.fn(),
    onAddSource: vi.fn(),
    onCreateList: vi.fn(),
    onQuiz: vi.fn(),
    onGenerateCourse: vi.fn(),
    onExamEntry: vi.fn(),
    onDeleteTrack: vi.fn(),
  };
}

/** Lets the confirm promise settle: askConfirm resolves in a few microtasks. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

/** Mounts the screen in the document so the confirm box can find its host. */
function mount(screen: HTMLElement): HTMLElement {
  document.body.append(screen);
  return screen;
}

function clickDelete(screen: HTMLElement): void {
  (screen.querySelector(".delete-track") as HTMLElement).click();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("track detail delete", () => {
  it("draws the Delete track button", () => {
    const screen = mount(renderTrackDetail({ state: "ready", track, trackId: 3, serverDown: false }, detailHandlers()));
    expect(screen.querySelector(".delete-track")).not.toBeNull();
  });

  it("sends nothing before the confirm is answered", async () => {
    const handlers = detailHandlers();
    const screen = mount(renderTrackDetail({ state: "ready", track, trackId: 3, serverDown: false }, handlers));
    clickDelete(screen);
    await settle();
    expect(screen.querySelector(".confirm-message")?.textContent).toBe(TRACK_DELETE_TEXT.question);
    vi.advanceTimersByTime(WINDOW_MS);
    expect(handlers.onDeleteTrack).not.toHaveBeenCalled();
  });

  it("sends nothing after Cancel in the confirm", async () => {
    const handlers = detailHandlers();
    const screen = mount(renderTrackDetail({ state: "ready", track, trackId: 3, serverDown: false }, handlers));
    clickDelete(screen);
    await settle();
    (screen.querySelector(".confirm-no") as HTMLElement).click();
    await settle();
    expect(screen.querySelector(".undo")).toBeNull();
    vi.advanceTimersByTime(WINDOW_MS);
    expect(handlers.onDeleteTrack).not.toHaveBeenCalled();
  });

  it("sends nothing after Undo", async () => {
    const handlers = detailHandlers();
    const screen = mount(renderTrackDetail({ state: "ready", track, trackId: 3, serverDown: false }, handlers));
    clickDelete(screen);
    await settle();
    (screen.querySelector(".confirm-yes") as HTMLElement).click();
    await settle();
    expect(screen.querySelector(".undo")?.textContent).toBe(PIN_TEXT.undo);
    (screen.querySelector(".undo") as HTMLElement).click();
    await settle();
    vi.advanceTimersByTime(WINDOW_MS);
    expect(handlers.onDeleteTrack).not.toHaveBeenCalled();
  });

  it("calls onDeleteTrack once after the confirm and the undo window", async () => {
    const handlers = detailHandlers();
    const screen = mount(renderTrackDetail({ state: "ready", track, trackId: 3, serverDown: false }, handlers));
    clickDelete(screen);
    await settle();
    (screen.querySelector(".confirm-yes") as HTMLElement).click();
    await settle();
    vi.advanceTimersByTime(WINDOW_MS);
    await settle();
    expect(handlers.onDeleteTrack).toHaveBeenCalledOnce();
  });

  it("shows the failure line when the last delete was refused", () => {
    const screen = mount(
      renderTrackDetail({ state: "ready", track, trackId: 3, serverDown: false, deleteFailed: true }, detailHandlers()),
    );
    expect(screen.querySelector(".track-delete .error")?.textContent).toBe(TRACK_DELETE_TEXT.error);
  });

  it("shows no delete button while the track is loading", () => {
    const screen = mount(renderTrackDetail({ state: "loading", track: null, trackId: 3, serverDown: false }, detailHandlers()));
    expect(screen.querySelector(".delete-track")).toBeNull();
  });
});

/** Panel state for the track handlers: the detail of track 3 is open and its view is loaded. */
function detailState() {
  return {
    tab: "tracks",
    tracks: undefined,
    trackScreen: { kind: "detail", trackId: 3 },
    trackViews: { 3: trackDetailView({ id: 3, name: "Algebra", deadline: "2026-12-31", priority: 1, created_at: "2026-01-02" }) },
  };
}

describe("track delete wiring", () => {
  it("after a confirmed delete the detail closes and the Tracks list reloads without the track", async () => {
    const state = detailState();
    const sent = [];
    const send = async (message) => {
      sent.push(message.type);
      if (message.type === "panel:tracks") return { items: [] };
      return undefined;
    };
    const draw = vi.fn();
    const handlers = trackHandlers({ state, send, draw, openCourseGenerate: vi.fn() });
    handlers.trackDetail.onDeleteTrack(3);
    await vi.waitFor(() => expect(state.tracks?.state).toBe("empty"));
    expect(sent).toEqual(["panel:deleteTrack", "panel:tracks"]);
    expect(state.trackScreen).toBeNull();
    expect(state.tracks.rows).toEqual([]);
    expect(draw).toHaveBeenCalled();
  });

  it("a refused delete keeps the detail with its error line", async () => {
    const state = detailState();
    const send = async (message) => {
      if (message.type === "panel:deleteTrack") throw new Error("refused");
      return undefined;
    };
    const draw = vi.fn();
    const handlers = trackHandlers({ state, send, draw, openCourseGenerate: vi.fn() });
    handlers.trackDetail.onDeleteTrack(3);
    await vi.waitFor(() => expect(state.trackDeleteFailed).toBe(true));
    expect(state.trackScreen).toEqual({ kind: "detail", trackId: 3 });
    const screen = document.body.appendChild(
      renderTracksView(state, { trackDetail: handlers.trackDetail }),
    );
    expect(screen.querySelector(".track-delete .error")?.textContent).toBe(TRACK_DELETE_TEXT.error);
  });

  it("Delete track on the detail sends panel:deleteTrack for the open track after the confirm", async () => {
    const state = detailState();
    const sent = [];
    const send = async (message) => {
      sent.push(message);
      return undefined;
    };
    const handlers = trackHandlers({ state, send, draw: vi.fn(), openCourseGenerate: vi.fn() });
    const screen = document.body.appendChild(
      renderTracksView(state, { trackDetail: handlers.trackDetail }),
    );
    clickDelete(screen);
    await settle();
    expect(sent).toEqual([]);
    (screen.querySelector(".confirm-yes") as HTMLElement).click();
    await settle();
    vi.advanceTimersByTime(WINDOW_MS);
    await vi.waitFor(() => expect(sent[0]).toEqual({ type: "panel:deleteTrack", trackId: 3 }));
  });

  it("navigating to track 7 inside the undo window still deletes only track 3", async () => {
    const state = detailState();
    const sent = [];
    const send = async (message) => {
      sent.push(message);
      return undefined;
    };
    const handlers = trackHandlers({ state, send, draw: vi.fn(), openCourseGenerate: vi.fn() });
    const screen = document.body.appendChild(
      renderTracksView(state, { trackDetail: handlers.trackDetail }),
    );
    clickDelete(screen);
    await settle();
    (screen.querySelector(".confirm-yes") as HTMLElement).click();
    await settle();
    handlers.trackDetail.onBack();
    handlers.onOpenTrack(7);
    vi.advanceTimersByTime(WINDOW_MS);
    await vi.waitFor(() =>
      expect(sent.filter((m) => m.type === "panel:deleteTrack")).toEqual([
        { type: "panel:deleteTrack", trackId: 3 },
      ]),
    );
    expect(state.trackScreen).toEqual({ kind: "detail", trackId: 7 });
  });
});
