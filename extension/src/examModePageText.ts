/**
 * Visible text of a page for the model fallback: sent only when no answer-detection rule reads a
 * question. Text only, never markup, script or style text, never input values (a password value is
 * an input value, so it is never read). Also the per-page-url limit on how often that text is sent.
 */

/** Longest page text sent to the core, in characters; the text past it is cut. */
export const PAGE_TEXT_MAX_CHARS = 20000;

/** Minimum time between two page-text sends for one page url, in milliseconds. */
export const PAGE_TEXT_MIN_INTERVAL_MS = 30000;

/** Element names whose text is never page text: code, styling, fallback markup and form input. */
const SKIPPED_ANCESTORS = "script,style,noscript,template,textarea";

/** The body text of `doc` as one line of single-spaced text, cut at PAGE_TEXT_MAX_CHARS. */
export function pageTextOf(doc: Document): string {
  const body = doc.body;
  if (body === null) return "";
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const parts: string[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node.parentElement?.closest(SKIPPED_ANCESTORS) != null) continue;
    parts.push(node.textContent ?? "");
  }
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, PAGE_TEXT_MAX_CHARS);
}

/** Decides whether a page url may send its page text now: at most once per PAGE_TEXT_MIN_INTERVAL_MS. */
export interface PageTextLimiter {
  allow(url: string): boolean;
}

/** A limiter over the clock `now` (milliseconds); each url keeps the time of its last allowed send. */
export function createPageTextLimiter(now: () => number): PageTextLimiter {
  const lastSent = new Map<string, number>();
  return {
    allow(url) {
      const at = now();
      // Drop the urls whose window has passed, so the map holds only urls sent within the interval.
      for (const [sentUrl, sentAt] of lastSent) {
        if (at - sentAt >= PAGE_TEXT_MIN_INTERVAL_MS) lastSent.delete(sentUrl);
      }
      if (lastSent.has(url)) return false;
      lastSent.set(url, at);
      return true;
    },
  };
}
