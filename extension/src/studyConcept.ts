import type { GraphPageOut } from "./coreClientGraph";
import { CoreHttpError } from "./coreClientErrors";

/** A study concept id. Only `studyConceptId` creates one, from a number the core returned. */
export type StudyConceptId = number & { readonly __brand: "StudyConceptId" };

/** What the page's concepts say about one page concept: one match, none, or two or more. */
export type StudyConceptMatch =
  | { status: "match"; conceptId: StudyConceptId }
  | { status: "none" }
  | { status: "ambiguous" };

/** The one client call the match needs: the stored graph of a page. */
export interface GraphPageReader {
  graphPage(pageKey: string): Promise<GraphPageOut>;
}

/** Brands a concept id the core returned. The only place a `StudyConceptId` is made. */
function studyConceptId(id: number): StudyConceptId {
  // The brand is a compile-time tag only; the runtime value stays the core's own id.
  return id as StudyConceptId;
}

/** Compares names as the page's names are compared: NFKC, trimmed, white space joined, lower case. */
export function normalizeName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Finds the study concept of a page concept by its names (label and also-known-as names).
 * Exactly one matching concept of the page gives a match; none gives none; two or more give ambiguous.
 */
export function matchStudyConcept(page: GraphPageOut, names: readonly string[]): StudyConceptMatch {
  const wanted = new Set(names.map(normalizeName).filter((name) => name !== ""));
  const hitIds = [...new Set(page.concepts.filter((concept) => wanted.has(normalizeName(concept.name))).map((concept) => concept.id))];
  const [only, ...rest] = hitIds;
  if (only === undefined) return { status: "none" };
  if (rest.length > 0) return { status: "ambiguous" };
  return { status: "match", conceptId: studyConceptId(only) };
}

/** HTTP status the core answers for a page it has no stored graph for. */
const HTTP_NOT_FOUND = 404;

/**
 * Reads the stored graph of a page and matches the page concept. A page the core has no graph for (404)
 * has no study concept; any other core error is thrown for the caller to report.
 */
export async function findStudyConcept(
  client: GraphPageReader,
  pageKey: string,
  names: readonly string[],
): Promise<StudyConceptMatch> {
  let page: GraphPageOut;
  try {
    page = await client.graphPage(pageKey);
  } catch (err) {
    if (err instanceof CoreHttpError && err.status === HTTP_NOT_FOUND) return { status: "none" };
    throw err;
  }
  return matchStudyConcept(page, names);
}
