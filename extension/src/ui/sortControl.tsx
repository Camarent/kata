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

/** Sort key select plus the direct/inverse toggle; a change calls onChange with the new key and direction. */
export function SortControl({ sort, order, hidden = [], onChange }: SortControlProps): JSX.Element {
  const options = KEY_OPTIONS.filter(([key]) => !hidden.includes(key));
  const toggled: SortOrder = order === "direct" ? "inverse" : "direct";
  return (
    <div class="sort-control">
      <label class="sort">
        {SORT_BY}
        <select onChange={(event) => onChange(event.currentTarget.value as SortKey, order)}>
          {options.map(([key, text]) => (
            <option key={key} value={key} selected={key === sort}>
              {text}
            </option>
          ))}
        </select>
      </label>
      <button type="button" class="sort-order" aria-pressed={order === "inverse"} onClick={() => onChange(sort, toggled)}>
        {SORT_DIRECTION_LABEL[order]}
      </button>
    </div>
  );
}

/** Sort control element: one key select (keys in `hidden` left out) and the direction toggle. */
export function renderSortControl(props: SortControlProps): HTMLElement {
  return mountPreactRoot(SortControl, props);
}
