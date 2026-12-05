/** A subject and the rows filed under it, in the order the rows came in. */
export interface SubjectGroup<TRow extends { readonly subject: string }> {
  readonly subject: string;
  readonly rows: ReadonlyArray<TRow>;
}

/**
 * Subject words for comparing two subjects: casefolded, punctuation dropped, and a trailing "s"
 * removed from longer words so "machines" matches "machine".
 */
function subjectWords(subject: string): ReadonlySet<string> {
  const words = subject
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .map((word) => (word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word));
  return new Set(words);
}

/** True when one subject's words are all in the other's: a prefix or token-subset of it. Empty subjects match only empty ones. */
function isNearDuplicate(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size === 0 || b.size === 0) return a.size === b.size;
  return [...a].every((word) => b.has(word)) || [...b].every((word) => a.has(word));
}

/**
 * Groups rows by their subject. Subjects that are near-duplicates merge into the group of the
 * first one seen, so "Virtual machine" and "Virtual machines (history)" share a group while
 * "Virtual memory" stays apart. Groups keep first-seen order.
 */
export function groupBySubject<TRow extends { readonly subject: string }>(
  rows: ReadonlyArray<TRow>,
): SubjectGroup<TRow>[] {
  const groups: {
    subject: string;
    words: ReadonlySet<string>;
    rows: TRow[];
  }[] = [];
  for (const row of rows) {
    const words = subjectWords(row.subject);
    const group = groups.find((candidate) => isNearDuplicate(candidate.words, words));
    if (group === undefined) groups.push({ subject: row.subject, words, rows: [row] });
    else group.rows.push(row);
  }
  return groups.map(({ subject, rows: groupRows }) => ({
    subject,
    rows: groupRows,
  }));
}
