/** The origin of a web page URL, or null for a page with no web origin (chrome://, about:, file:). */
export const webOriginOf = (url: string): string | null => {
  const parsed = new URL(url);
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
};
