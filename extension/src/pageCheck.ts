import type { PageRefusal } from "./messages";
import { webOriginOf } from "./webOrigin";

/** Total length of all block texts below which a page has too little text to scan. */
export const NEAR_EMPTY_CHARS = 100;

const PDF_CONTENT_TYPE = "application/pdf";
const HTTP_ERROR_STATUS = 400;

/** What the scan needs to know about the document: its address and its MIME type. */
export interface PageFacts {
  readonly url: string;
  readonly contentType: string;
}

/**
 * Why the page cannot be scanned, or undefined for a normal page. `timing` is the navigation timing entry
 * of the page load; a missing or 0 `responseStatus` is not an error, because some pages report none.
 * Checks run in this order: browser page, PDF, error page, near empty.
 */
export function pageRefusal(
  page: PageFacts,
  timing: { readonly responseStatus?: number } | undefined,
  blockTexts: readonly string[],
): PageRefusal | undefined {
  if (webOriginOf(page.url) === null) return "browser_page";
  if (page.contentType === PDF_CONTENT_TYPE) return "pdf";
  if ((timing?.responseStatus ?? 0) >= HTTP_ERROR_STATUS) return "error_page";
  const totalChars = blockTexts.reduce((sum, text) => sum + text.length, 0);
  if (totalChars < NEAR_EMPTY_CHARS) return "near_empty";
  return undefined;
}
