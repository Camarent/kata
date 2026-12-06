import type { PanelMessage } from "./messages";
import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import type { Track, TrackPage } from "./coreClientTypes";
import type { TrackDetailView } from "./ui/panel/trackDetail";
import type { TrackCreateHandlers } from "./ui/panel/trackCreate";
import type { TrackRowView, TrackSortKey, TracksTabProps } from "./ui/panel/tracksTab";
import type { SortOrder } from "./ui/sortControl";
import { routeScreen } from "./ui/panel/router";

/** One track as the Tracks tab draws it. The core sends no progress or pace, so the status stands in for progress. */
export function trackRowView(track: Track): TrackRowView {
  return { id: track.id, name: track.name, progress: track.status, tooSlow: false, added: track.created_at, priority: track.priority };
}

/**
 * One track as the detail screen draws it. The core Track has no goal, progress, velocity or pace flags,
 * so those take neutral empty values (open work is not tracked in code); the items stand in for the sources.
 */
export function trackDetailView(track: Track): TrackDetailView {
  return {
    name: track.name,
    goal: "",
    deadline: track.deadline,
    progress: "",
    velocity: "",
    finishEarly: false,
    tooSlow: false,
    dropReason: null,
    sources: track.items.map((item) => item.label),
  };
}

/**
 * Rows in the order the sort key asks for, direct or inverse. Name sorts by text, added by the core
 * created_at, relevance by the core priority; viewed has no field and keeps the core order.
 * Rows missing the key's field keep their place at the end of the direct order.
 */
export function sortTrackRows(rows: TrackRowView[], sort: TrackSortKey, order: SortOrder = "direct"): TrackRowView[] {
  const sorted = [...rows].sort(trackComparator(sort));
  return order === "inverse" ? sorted.reverse() : sorted;
}

/** Comparator for one sort key; a missing field sorts after every present one. */
function trackComparator(sort: TrackSortKey): (a: TrackRowView, b: TrackRowView) => number {
  if (sort === "name") return (a, b) => a.name.localeCompare(b.name);
  if (sort === "added") return (a, b) => compareMissingLast(a.added, b.added, (x, y) => x.localeCompare(y));
  if (sort === "relevance") return (a, b) => compareMissingLast(a.priority, b.priority, (x, y) => x - y);
  return () => 0;
}

/** Compares two optional values; an undefined value sorts after a defined one. */
function compareMissingLast<T>(a: T | undefined, b: T | undefined, compare: (x: T, y: T) => number): number {
  if (a === undefined || b === undefined) return (a === undefined ? 1 : 0) - (b === undefined ? 1 : 0);
  return compare(a, b);
}

/**
 * Loads the Tracks tab from the panel:tracks reply; a refused list shows the could-not-load state.
 * The caller passes the panel state, its message sender and its redraw.
 */
export async function loadTrackList(
  state: PanelState,
  send: <T>(message: PanelMessage) => Promise<T>,
  draw: () => void,
): Promise<void> {
  const sort = state.tracks?.sort ?? "name";
  const order = state.tracks?.order ?? "direct";
  state.tracks = { state: "loading", rows: [], sort, order };
  draw();
  try {
    const page = await send<TrackPage>({ type: "panel:tracks" });
    const rows = page.items.map(trackRowView);
    state.trackViews = Object.fromEntries(page.items.map((track) => [track.id, trackDetailView(track)]));
    state.tracks = { state: rows.length === 0 ? "empty" : "ready", rows: sortTrackRows(rows, sort, order), sort, order };
  } catch {
    state.tracks = { state: "error", rows: [], sort, order };
  }
  draw();
}

/** Steps between the track screens: back to the list, open add-source or quiz from the detail, back to the detail. */
export function trackScreenNav(
  state: PanelState,
  draw: () => void,
): { backFromTrack: () => void; openFromDetail: (kind: "source-add" | "quiz") => void; backToDetail: () => void } {
  /** Track the detail, add-source or quiz screen belongs to; undefined when no such screen is open. */
  const shownTrackId = (): number | undefined => {
    const screen = state.trackScreen;
    return screen === undefined || screen === null || screen.kind === "create" ? undefined : screen.trackId;
  };
  return {
    backFromTrack: () => {
      state.trackScreen = null;
      draw();
    },
    openFromDetail: (kind) => {
      const trackId = shownTrackId();
      if (trackId === undefined) return;
      state.trackScreen = { kind, trackId };
      draw();
    },
    backToDetail: () => {
      const trackId = shownTrackId();
      state.trackScreen = trackId === undefined ? null : { kind: "detail", trackId };
      draw();
    },
  };
}

/** What the create-track form needs from the panel: its state, the panel message sender, the list reload and the back step. */
export interface TrackCreateDeps {
  state: PanelState;
  send: <T>(message: PanelMessage) => Promise<T>;
  loadTracks: () => Promise<void>;
  onCancel: () => void;
}

/** Create-track form handlers: save sends the name and deadline, then the list reloads; cancel goes back. */
export function trackCreateHandlers(deps: TrackCreateDeps): TrackCreateHandlers {
  return {
    // A refused save rejects: the form shows its error line and stays open. The core takes only a name and deadline.
    async onCreate(input) {
      await deps.send<Track>({ type: "panel:createTrack", input: { name: input.name, deadline: input.deadline } });
      deps.state.trackScreen = null;
      await deps.loadTracks();
    },
    onCancel: deps.onCancel,
  };
}

/** Tracks tab: the state the panel holds (loading until the panel:tracks reply arrives), with its rows. */
export function renderTracksView(state: PanelState, handlers: PanelHandlers): HTMLElement {
  if (state.trackScreen?.kind === "detail" && handlers.trackDetail !== undefined) {
    const track = state.trackViews?.[state.trackScreen.trackId] ?? null;
    const serverDown = state.link?.serverUp === false;
    const props = track === null ? { state: "loading" as const, track, serverDown } : { state: "ready" as const, track, serverDown };
    return routeScreen("track-detail", props, handlers.trackDetail);
  }
  if (state.trackScreen?.kind === "source-add" && handlers.sourceAdd !== undefined) {
    return routeScreen("source-add", { status: "idle" }, handlers.sourceAdd);
  }
  if (state.trackScreen?.kind === "quiz" && handlers.quizRun !== undefined) {
    // No quiz questions are loaded yet, so the run shows its loading line.
    return routeScreen("quiz-run", { state: "loading", index: 0, total: 0 }, handlers.quizRun);
  }
  if (state.trackScreen?.kind === "create" && handlers.trackCreate !== undefined) {
    return routeScreen("track-create", { state: "form" }, handlers.trackCreate);
  }
  const props: TracksTabProps = state.tracks ?? { state: "loading", rows: [], sort: "name" };
  const actions = {
    onOpen: (trackId: number) => handlers.onOpenTrack?.(trackId),
    onNew: () => handlers.onNewTrack?.(),
    onSort: (sort: TrackSortKey, order: SortOrder) => handlers.onSortTracks?.(sort, order),
  };
  return routeScreen("tracks-tab", props, actions);
}
