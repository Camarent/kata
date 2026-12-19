import type { SortOrder } from "../sortControl";

/** Copies the rows, sorts the copy by the comparator, and reverses it for the inverse order; the input is left as it is. */
export function sortRows<T>(rows: readonly T[], compare: (a: T, b: T) => number, order: SortOrder): T[] {
  const sorted = [...rows].sort(compare);
  return order === "inverse" ? sorted.reverse() : sorted;
}

/** Sorts rows by the topic key: rows with a topic first in text order, rows without one at the end (first when inverse). */
export function sortRowsByTopic<T extends { topic?: string }>(rows: readonly T[], order: SortOrder): T[] {
  return sortRows(rows, compareTopic, order);
}

/** Compares two rows by their optional topic text; a row without a topic sorts after every row with one. */
function compareTopic(a: { topic?: string }, b: { topic?: string }): number {
  if (a.topic === undefined || b.topic === undefined)
    return (a.topic === undefined ? 1 : 0) - (b.topic === undefined ? 1 : 0);
  return a.topic.localeCompare(b.topic);
}
