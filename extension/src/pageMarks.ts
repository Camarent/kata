import type { ScanConceptItem } from "./coreClientTypes";
import type { HighlightResult } from "./highlight";

/**
 * The last highlight results of a page and the concepts the user dropped (ignored or deleted) on it.
 * `current` is what to draw: the kept results without the dropped concepts. A later highlight with
 * the same concept does not bring it back; only `allow` does.
 */
export interface PageMarks {
  set(results: HighlightResult[]): void;
  drop(conceptId: number): void;
  allow(conceptId: number): void;
  current(): HighlightResult[];
  clear(): void;
}

/** Marks state of one page; a fresh one has no results and no dropped concepts. */
export function createPageMarks(): PageMarks {
  let results: HighlightResult[] = [];
  const dropped = new Set<number>();
  const isShown = (item: ScanConceptItem): boolean => item.conceptId === null || !dropped.has(item.conceptId);
  return {
    set(next) {
      results = next;
    },
    drop(conceptId) {
      dropped.add(conceptId);
    },
    allow(conceptId) {
      dropped.delete(conceptId);
    },
    current() {
      return results.map((result) =>
        result.concepts === undefined ? result : { ...result, concepts: result.concepts.filter(isShown) },
      );
    },
    clear() {
      results = [];
    },
  };
}
