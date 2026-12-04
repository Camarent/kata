import type { JSX } from "preact";
import { mountPreactRoot } from "../jsx/mount";
import { SIGNIN_TEXT, TRACKS_TAB_TEXT } from "../strings";

const {
  title: TITLE,
  empty: EMPTY,
  open: OPEN,
  newTrack: NEW_TRACK,
  sortBy: SORT_BY,
  nameSort: NAME_SORT,
  addedSort: ADDED_SORT,
  viewedSort: VIEWED_SORT,
  relevanceSort: RELEVANCE_SORT,
  progress: PROGRESS,
  tooSlow: TOO_SLOW,
  loadFailed: LOAD_FAILED,
} = TRACKS_TAB_TEXT;
const UNREACHABLE = SIGNIN_TEXT.unreachable;

/** What the tracks tab shows: a list, or one of the states from the inventory. */
export type TrackScreenState = "ready" | "empty" | "loading" | "error" | "offline";

/** Sort keys the tab offers; the caller sorts the rows it passes in. */
export type TrackSortKey = "name" | "added" | "viewed" | "relevance";

/** One row of the tracks tab: name, progress text and whether the pace is too slow. */
export interface TrackRowView {
  id: number;
  name: string;
  progress: string;
  tooSlow: boolean;
}

/** Props of the tracks tab: its state, the rows (ready only) and the current sort key. */
export interface TracksTabProps {
  state: TrackScreenState;
  rows: TrackRowView[];
  sort: TrackSortKey;
}

/** Handlers of the tracks tab: open one track, start a new one, change the sort key. */
export interface TracksTabHandlers {
  onOpen: (trackId: number) => void;
  onNew: () => void;
  onSort: (sort: TrackSortKey) => void;
}

const SORT_OPTIONS: ReadonlyArray<readonly [TrackSortKey, string]> = [
  ["name", NAME_SORT],
  ["added", ADDED_SORT],
  ["viewed", VIEWED_SORT],
  ["relevance", RELEVANCE_SORT],
];

/** Sort select: one option per sort key, the current one selected; a change calls onSort. */
function SortControls({ sort, onSort }: { sort: TrackSortKey; onSort: (sort: TrackSortKey) => void }): JSX.Element {
  return (
    <label class="sort">
      {SORT_BY}
      <select onChange={(event) => onSort(event.currentTarget.value as TrackSortKey)}>
        {SORT_OPTIONS.map(([key, text]) => (
          <option key={key} value={key} selected={key === sort}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Track list: one row per track, each a wa-card with its progress and an optional too-slow badge. */
function TrackList({ rows, onOpen }: { rows: TrackRowView[]; onOpen: (trackId: number) => void }): JSX.Element {
  return (
    <ul class="track-list">
      {rows.map((row) => (
        <li key={row.id} class="track-row">
          <wa-card>
            <span class="name">{row.name}</span>
            <span class="progress">{`${PROGRESS}: ${row.progress}`}</span>
            <button type="button" class="btn open-track" onClick={() => onOpen(row.id)}>
              {OPEN}
            </button>
            {row.tooSlow && <wa-badge class="too-slow">{TOO_SLOW}</wa-badge>}
          </wa-card>
        </li>
      ))}
    </ul>
  );
}

type TracksTabViewProps = TracksTabProps & { readonly handlers: TracksTabHandlers };

/** Tracks tab markup: the state message or the sort control and list, then the New track button. */
function TracksTab({ state, rows, sort, handlers }: TracksTabViewProps): JSX.Element {
  let body: JSX.Element;
  if (state === "error") {
    body = <p class="error">{LOAD_FAILED}</p>;
  } else if (state === "offline") {
    body = <p class="offline">{UNREACHABLE}</p>;
  } else if (state === "empty") {
    body = <p class="empty">{EMPTY}</p>;
  } else if (state === "ready") {
    body = (
      <>
        <SortControls sort={sort} onSort={handlers.onSort} />
        <TrackList rows={rows} onOpen={handlers.onOpen} />
      </>
    );
  } else {
    body = <></>;
  }
  return (
    <section class="tracks-tab" data-state={state} aria-busy={state === "loading" ? "true" : undefined}>
      <h2>{TITLE}</h2>
      {body}
      <button type="button" class="btn new-track" onClick={() => handlers.onNew()}>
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
export function renderTracksTab(props: TracksTabProps, handlers: TracksTabHandlers): HTMLElement {
  return mountPreactRoot(TracksTab,{ ...props, handlers });
}
