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
