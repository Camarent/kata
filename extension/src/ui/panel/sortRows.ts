import type { SortOrder } from "../sortControl";

/** Copies the rows, sorts the copy by the comparator, and reverses it for the inverse order; the input is left as it is. */
export function sortRows<T>(rows: readonly T[], compare: (a: T, b: T) => number, order: SortOrder): T[] {
  const sorted = [...rows].sort(compare);
  return order === "inverse" ? sorted.reverse() : sorted;
}
