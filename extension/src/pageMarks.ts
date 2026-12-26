import type { ScanConceptItem } from "./coreClientTypes";
import type { HighlightResult } from "./highlight";

/**
 * The last highlight results of a page, the concepts the user dropped (ignored or deleted) on it, and
 * the state the user set per concept. `current` is what to draw: the kept results without the dropped
 * concepts, each concept showing its user-set state. A later highlight with the same concept does not
 * bring it back; only `allow` does.
 */
export interface PageMarks {
  set(results: HighlightResult[]): void;
  drop(conceptId: number): void;
  allow(conceptId: number): void;
  setState(conceptId: number, state: ScanConceptItem["state"]): void;
  current(): HighlightResult[];
  clear(): void;
}

/** Marks state of one page; a fresh one has no results, no dropped concepts and no user-set states. */
export function createPageMarks(): PageMarks {
  let results: HighlightResult[] = [];
  const dropped = new Set<number>();
  const states = new Map<number, ScanConceptItem["state"]>();
  const isShown = (item: ScanConceptItem): boolean => item.conceptId === null || !dropped.has(item.conceptId);
  const withUserState = (item: ScanConceptItem): ScanConceptItem => {
    if (item.conceptId === null) return item;
    const state = states.get(item.conceptId);
    return state === undefined ? item : { ...item, state };
  };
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
    setState(conceptId, state) {
      states.set(conceptId, state);
    },
    current() {
      return results.map((result) =>
        result.concepts === undefined
          ? result
          : { ...result, concepts: result.concepts.filter(isShown).map(withUserState) },
      );
    },
    clear() {
      results = [];
      states.clear();
    },
  };
}
