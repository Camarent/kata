import type { ChromeLike, PageRefusal, ScanResponse } from "./messages";
import { scanSecrets } from "./secretScan";
import { webOriginOf } from "./webOrigin";

/** A page the scan may read: its address and title as the page reports them, and its blocks without secret text. */
export interface PageRead {
  url: string;
  title: string;
  blocks: ScanResponse["blocks"];
  /** Blocks left out because `scanSecrets` finds a secret in their text. */
  secretBlocks: number;
}

/** The outcome of a page read: the page, or the refusal code when the page cannot be scanned. */
export type PageReadResult = { kind: "ok"; page: PageRead } | { kind: "refused"; refusal: PageRefusal };

/**
 * Characters per window of a block the secret scan reads. `scanSecrets` is quadratic on one long run of letters
 * and digits, so a long block is scanned window by window; a secret shorter than the overlap sits whole in a window.
 */
const SECRET_WINDOW_CHARS = 4000;
const SECRET_WINDOW_OVERLAP_CHARS = 512;

/** True when `scanSecrets` finds a secret in the block text, read window by window when the text is long. */
function hasSecret(text: string): boolean {
  if (text.length <= SECRET_WINDOW_CHARS) return scanSecrets(text).length > 0;
  const step = SECRET_WINDOW_CHARS - SECRET_WINDOW_OVERLAP_CHARS;
  for (let start = 0; start < text.length; start += step) {
    if (scanSecrets(text.slice(start, start + SECRET_WINDOW_CHARS)).length > 0) return true;
  }
  return false;
}

/**
 * Sends `scan` to the tab and reads its page. A tab with no content script, a reply with no address, an address
 * that is not a web page, or a reply that carries a refusal gives the refusal `browser_page` or the reply's own.
 */
export async function readPage(api: Pick<ChromeLike, "tabs">, tabId: number): Promise<PageReadResult> {
  let reply: Partial<ScanResponse> | undefined;
  try {
    reply = (await api.tabs.sendMessage(tabId, { type: "scan" })) as Partial<ScanResponse> | undefined;
  } catch {
    return { kind: "refused", refusal: "browser_page" };
  }
  if (reply?.refusal !== undefined) return { kind: "refused", refusal: reply.refusal };
  if (typeof reply?.url !== "string" || webOriginOf(reply.url) === null || !Array.isArray(reply.blocks)) {
    return { kind: "refused", refusal: "browser_page" };
  }
  const blocks = reply.blocks.filter((block) => !hasSecret(block.text));
  return {
    kind: "ok",
    page: {
      url: reply.url,
      title: reply.title ?? "",
      blocks,
      secretBlocks: reply.blocks.length - blocks.length,
    },
  };
}
