import type { JSX } from "preact";
import { mountPreactRoot } from "../jsx/mount";
import { SIGNIN_TEXT, TRACK_DETAIL_TEXT, TRACKS_TAB_TEXT } from "../strings";
import { SortControl, type SortKey, type SortOrder } from "../sortControl";

const {
  title: TITLE,
  empty: EMPTY,
  open: OPEN,
  newTrack: NEW_TRACK,
  progress: PROGRESS,
  tooSlow: TOO_SLOW,
  loadFailed: LOAD_FAILED,
} = TRACKS_TAB_TEXT;
// The velocity label is the detail screen's; the tracks tab card reuses it rather than adding a key.
const { velocity: VELOCITY, notSet: NOT_SET } = TRACK_DETAIL_TEXT;
const UNREACHABLE = SIGNIN_TEXT.unreachable;

/** What the tracks tab shows: a list, or one of the states from the inventory. */
export type TrackScreenState =
  "ready" | "empty" | "loading" | "error" | "offline";

/** Sort keys the tab offers; the shared sort control holds the same keys. */
export type TrackSortKey = SortKey;

/**
 * One row of the tracks tab: name, progress text and bar, velocity text and whether the pace is too slow.
 * `progressPercent` is null when the track has no goal to measure. `added` (the core created_at) and
 * `priority` (the core priority) are set only when the core row carries them; a sort key whose field no
 * row has is hidden.
 */
export interface TrackRowView {
  id: number;
  name: string;
  /** The goal's name and deadline as one line; unset when the track has no goal. */
  goalLine?: string;
  /** The goal's pace in words (ahead, on track or behind); unset without a dated goal with progress. */
  paceText?: string;
  progress: string;
  /** Progress as a whole percentage for the bar; null when the track has no goal to measure. */
  progressPercent: number | null;
  velocity: string;
  tooSlow: boolean;
  added?: string;
  priority?: number;
}

/** Props of the tracks tab: its state, the rows (ready only), the current sort key and its direction. */
export interface TracksTabProps {
  state: TrackScreenState;
  rows: TrackRowView[];
  sort: TrackSortKey;
  /** Sort direction; unset means direct. */
  order?: SortOrder;
}

/** Handlers of the tracks tab: open one track, start a new one, change the sort key or its direction. */
interface TracksTabHandlers {
  onOpen: (trackId: number) => void;
  onNew: () => void;
  onSort: (sort: TrackSortKey, order: SortOrder) => void;
}

/** Sort keys a track list cannot offer: viewed and topic (the track row has neither field), and each key whose field no row has. */
function hiddenTrackSortKeys(rows: TrackRowView[]): SortKey[] {
  const hidden: SortKey[] = ["viewed", "topic"];
  if (!rows.some((row) => row.added !== undefined)) hidden.push("added");
  if (!rows.some((row) => row.priority !== undefined)) hidden.push("relevance");
  return hidden;
}

/** Track list: one row per track, each a wa-card with its progress bar, velocity and an optional too-slow banner. */
function TrackList({
  rows,
  onOpen,
}: {
  rows: TrackRowView[];
  onOpen: (trackId: number) => void;
}): JSX.Element {
  return (
    <ul class="track-list">
      {rows.map((row) => (
        <li key={row.id} class="track-row">
          <wa-card>
            <span class="name">{row.name}</span>
            {row.goalLine !== undefined && (
              <p class="path goal-line">{row.goalLine}</p>
            )}
            {row.paceText !== undefined && <p class="pace">{row.paceText}</p>}
            <span class="progress">{`${PROGRESS}: ${row.progress === "" ? NOT_SET : row.progress}`}</span>
            {row.progressPercent !== null && (
              <div class="bar" role="img" aria-label={row.progress}>
                <i style={`width: ${row.progressPercent}%`} />
              </div>
            )}
            {row.velocity !== "" && (
              <p class="velocity">{`${VELOCITY}: ${row.velocity}`}</p>
            )}
            <button
              type="button"
              class="btn open-track"
              onClick={() => onOpen(row.id)}
            >
              {OPEN}
            </button>
            {row.tooSlow && <p class="banner warn too-slow">{TOO_SLOW}</p>}
          </wa-card>
        </li>
      ))}
    </ul>
  );
}

type TracksTabViewProps = TracksTabProps & {
  readonly handlers: TracksTabHandlers;
};

/** Tracks tab markup: the state message or the sort control and list, then the New track button. */
function TracksTab({
  state,
  rows,
  sort,
  order = "direct",
  handlers,
}: TracksTabViewProps): JSX.Element {
  let body: JSX.Element;
  if (state === "error") {
    body = <p class="error">{LOAD_FAILED}</p>;
  } else if (state === "offline") {
    body = <p class="offline">{UNREACHABLE}</p>;
  } else if (state === "empty") {
    body = <p class="empty">{EMPTY}</p>;
  } else if (state === "ready") {
    const hidden = hiddenTrackSortKeys(rows);
    body = (
      <>
        <div class="sort-row">
          <SortControl
            sort={hidden.includes(sort) ? "name" : sort}
            order={order}
            hidden={hidden}
            onChange={(key, next) => handlers.onSort(key, next)}
          />
        </div>
        <TrackList rows={rows} onOpen={handlers.onOpen} />
      </>
    );
  } else {
    body = <></>;
  }
  return (
    <section
      class="tracks-tab"
      data-state={state}
      aria-busy={state === "loading" ? "true" : undefined}
    >
      <h2>{TITLE}</h2>
      {body}
      <button
        type="button"
        class="btn new-track"
        onClick={() => handlers.onNew()}
      >
        {NEW_TRACK}
      </button>
    </section>
  );
}

/**
 * Tracks tab: "You have no tracks yet." when empty, one row per track with its progress and a
 * "Too slow for the deadline." note, the sort control, and the New track button. Error and offline
 * states show their message in place of the list.
 */
export function renderTracksTab(
  props: TracksTabProps,
  handlers: TracksTabHandlers,
): HTMLElement {
  return mountPreactRoot(TracksTab, { ...props, handlers });
}
