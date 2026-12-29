import type { ConceptScanResult } from "./conceptScan";

/** A study concept id. Only `studyConceptId` creates one, from a number the core returned. */
export type StudyConceptId = number & { readonly __brand: "StudyConceptId" };

/** What the page's concepts say about one page concept: one match, none, or two or more. */
export type StudyConceptMatch =
  | { status: "match"; conceptId: StudyConceptId }
  | { status: "none" }
  | { status: "ambiguous" };

/** Brands a concept id the core returned. The only place a `StudyConceptId` is made. */
export function studyConceptId(id: number): StudyConceptId {
  // The brand is a compile-time tag only; the runtime value stays the core's own id.
  return id as StudyConceptId;
}

/**
 * The study concept a scan result matches: the concepts with an id in blocks not skipped, the new ones when
 * there are any, else all of them. No id gives none, one distinct id gives a match, two or more ambiguous.
 */
export function scanStudyMatch(result: ConceptScanResult): StudyConceptMatch {
  const withId = result.blocks
    .filter((block) => !block.skipped)
    .flatMap((block) => block.concepts)
    .flatMap((concept) => (concept.conceptId === null ? [] : [{ id: concept.conceptId, state: concept.state }]));
  const newOnes = withId.filter((concept) => concept.state === "new");
  const pool = newOnes.length > 0 ? newOnes : withId;
  const [only, ...rest] = [...new Set(pool.map((concept) => concept.id))];
  if (only === undefined) return { status: "none" };
  if (rest.length > 0) return { status: "ambiguous" };
  return { status: "match", conceptId: studyConceptId(only) };
}
