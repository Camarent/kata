/** A URL with a scheme, such as https://example.org/page: shown whole. */
const URL_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

/** One reference label: a URL stays whole; a file path shows only its last segment, without directories. */
export function referenceLabel(source: string): string {
  if (URL_PATTERN.test(source)) return source;
  const segments = source.split(/[\\/]/).filter((segment) => segment !== "");
  return segments[segments.length - 1] ?? source;
}

/** The distinct reference labels of a concept, in the order of their first source. */
export function referenceLabels(sources: readonly string[]): string[] {
  return [...new Set(sources.map(referenceLabel).filter((label) => label !== ""))];
}
