import type { JSX } from "preact";
import { mountPreactRoot } from "./jsx/mount";
import { SORT_DIRECTION_LABEL, TRACKS_TAB_TEXT } from "./strings";

const { sortBy: SORT_BY, nameSort: NAME_SORT, addedSort: ADDED_SORT, viewedSort: VIEWED_SORT, relevanceSort: RELEVANCE_SORT } =
  TRACKS_TAB_TEXT;

/** Sort keys the control offers; a list passes the keys it cannot offer as `hidden`. */
export type SortKey = "name" | "added" | "viewed" | "relevance";

/** Direction of the sort: direct is the natural order of the key, inverse reverses it. */
export type SortOrder = "direct" | "inverse";

/** Props of the sort control: the current key and direction, the keys to hide, and the change handler. */
export interface SortControlProps {
  sort: SortKey;
  order: SortOrder;
  hidden?: readonly SortKey[];
  onChange: (sort: SortKey, order: SortOrder) => void;
}

const KEY_OPTIONS: ReadonlyArray<readonly [SortKey, string]> = [
  ["name", NAME_SORT],
  ["added", ADDED_SORT],
  ["viewed", VIEWED_SORT],
  ["relevance", RELEVANCE_SORT],
];

/** Sort keys as a row of toggle buttons (the current key pressed) plus the direction icon button; a click calls onChange. */
export function SortControl({ sort, order, hidden = [], onChange }: SortControlProps): JSX.Element {
  const options = KEY_OPTIONS.filter(([key]) => !hidden.includes(key));
  const toggled: SortOrder = order === "direct" ? "inverse" : "direct";
  return (
    <div class="sort-control" role="group" aria-label={SORT_BY}>
      <span class="sort-label">{SORT_BY}</span>
      {options.map(([key, text]) => (
        <button key={key} type="button" class="sort-key" aria-pressed={key === sort} onClick={() => onChange(key, order)}>
          {text}
        </button>
      ))}
      <button
        type="button"
        class="sort-order"
        aria-label={SORT_DIRECTION_LABEL[order]}
        data-order={order}
        onClick={() => onChange(sort, toggled)}
      >
        <svg class="sort-order-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path
            d="M8 2.5v11M4 9.5l4 4 4-4"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </button>
    </div>
  );
}

/** Sort control element: one button per key (keys in `hidden` left out) and the direction toggle. */
export function renderSortControl(props: SortControlProps): HTMLElement {
  return mountPreactRoot(SortControl, props);
}
