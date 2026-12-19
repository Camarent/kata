import type { TrackRowView, TrackSortKey } from "./ui/panel/tracksTab";
import type { SortOrder } from "./ui/sortControl";
import { sortRows } from "./ui/panel/sortRows";

/**
 * Rows in the order the sort key asks for, direct or inverse. Name sorts by text, added by the core
 * created_at, relevance by the core priority; viewed has no field and keeps the core order.
 * Rows missing the key's field keep their place at the end of the direct order.
 */
export function sortTrackRows(
  rows: TrackRowView[],
  sort: TrackSortKey,
  order: SortOrder = "direct",
): TrackRowView[] {
  return sortRows(rows, trackComparator(sort), order);
}

/** Comparator for one sort key; a missing field sorts after every present one. */
function trackComparator(
  sort: TrackSortKey,
): (a: TrackRowView, b: TrackRowView) => number {
  if (sort === "name") return (a, b) => a.name.localeCompare(b.name);
  if (sort === "added")
    return (a, b) =>
      compareMissingLast(a.added, b.added, (x, y) => x.localeCompare(y));
  if (sort === "relevance")
    return (a, b) =>
      compareMissingLast(a.priority, b.priority, (x, y) => x - y);
  return () => 0;
}

/** Compares two optional values; an undefined value sorts after a defined one. */
function compareMissingLast<T>(
  a: T | undefined,
  b: T | undefined,
  compare: (x: T, y: T) => number,
): number {
  if (a === undefined || b === undefined)
    return (a === undefined ? 1 : 0) - (b === undefined ? 1 : 0);
  return compare(a, b);
}
