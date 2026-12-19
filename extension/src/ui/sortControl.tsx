import type { JSX } from "preact";
import { mountPreactRoot } from "./jsx/mount";
import { SORT_TEXT } from "./sortText";
import { TRACKS_TAB_TEXT } from "./strings";

const {
  sortBy: SORT_BY,
  nameSort: NAME_SORT,
  addedSort: ADDED_SORT,
  viewedSort: VIEWED_SORT,
  relevanceSort: RELEVANCE_SORT,
} = TRACKS_TAB_TEXT;

/** Sort keys the control offers; a list passes the keys it cannot offer as `hidden`. */
export type SortKey = "name" | "topic" | "added" | "viewed" | "relevance";

/** Direction of the sort: direct is the natural order of the key (A to Z), inverse reverses it (Z to A). */
export type SortOrder = "direct" | "inverse";

/** Props of the sort control: the current key and direction, the keys to hide, and the change handler. The key type is generic so a screen whose sort keys are a subset of SortKey (the review list) can pass its narrower choice through. */
export interface SortControlProps<Key extends SortKey = SortKey> {
  sort: Key;
  order: SortOrder;
  hidden?: readonly SortKey[];
  onChange: (sort: Key, order: SortOrder) => void;
}

const KEY_OPTIONS: ReadonlyArray<readonly [SortKey, string]> = [
  ["name", NAME_SORT],
  ["topic", SORT_TEXT.topicSort],
  ["added", ADDED_SORT],
  ["viewed", VIEWED_SORT],
  ["relevance", RELEVANCE_SORT],
];

const ORDER_OPTIONS: ReadonlyArray<readonly [SortOrder, string]> = [
  ["direct", SORT_TEXT.directLabel],
  ["inverse", SORT_TEXT.inverseLabel],
];

/** Sort control: a native select for the key and one for the direction (A to Z, Z to A); each change calls onChange. */
export function SortControl<Key extends SortKey = SortKey>({
  sort,
  order,
  hidden = [],
  onChange,
}: SortControlProps<Key>): JSX.Element {
  const options = KEY_OPTIONS.filter(([key]) => !hidden.includes(key));
  return (
    <div class="sort-control" role="group" aria-label={SORT_BY}>
      <span class="sort-label">{SORT_BY}</span>
      <select
        class="sort-key"
        aria-label={SORT_BY}
        value={sort}
        onChange={(event) =>
          onChange(event.currentTarget.value as Key, order)
        }
      >
        {options.map(([key, text]) => (
          <option key={key} value={key} selected={key === sort}>
            {text}
          </option>
        ))}
      </select>
      <select
        class="sort-order"
        aria-label={SORT_TEXT.orderTitle}
        data-order={order}
        value={order}
        onChange={(event) =>
          onChange(sort, event.currentTarget.value as SortOrder)
        }
      >
        {ORDER_OPTIONS.map(([value, text]) => (
          <option key={value} value={value} selected={value === order}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Sort control element: a key select (keys in `hidden` left out) and a direction select. */
export function renderSortControl<Key extends SortKey = SortKey>(
  props: SortControlProps<Key>,
): HTMLElement {
  return mountPreactRoot(SortControl<Key>, props);
}
