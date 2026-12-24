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

/**
 * The outcome of a page read: the page, or the refusal code when the page cannot be scanned. A refused page
 * keeps its web address in `url` when the reply reported one; a refusal with no web address has no `url`.
 */
export type PageReadResult =
  | { kind: "ok"; page: PageRead }
  | { kind: "refused"; refusal: PageRefusal; url?: string };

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
 * `options.explicit` marks a scan the user started, which the page answers without the near_empty refusal.
 */
export async function readPage(
  api: { tabs: Pick<ChromeLike["tabs"], "sendMessage"> },
  tabId: number,
  options?: { explicit?: boolean },
): Promise<PageReadResult> {
  let reply: Partial<ScanResponse> | undefined;
  try {
    reply = (await api.tabs.sendMessage(tabId, {
      type: "scan",
      ...(options?.explicit === true ? { explicit: true } : {}),
    })) as Partial<ScanResponse> | undefined;
  } catch {
    return { kind: "refused", refusal: "browser_page" };
  }
  const webUrl = typeof reply?.url === "string" && webOriginOf(reply.url) !== null ? reply.url : undefined;
  if (reply?.refusal !== undefined) {
    return webUrl === undefined
      ? { kind: "refused", refusal: reply.refusal }
      : { kind: "refused", refusal: reply.refusal, url: webUrl };
  }
  if (webUrl === undefined || !Array.isArray(reply?.blocks)) {
    return { kind: "refused", refusal: "browser_page" };
  }
  const blocks = reply.blocks.filter((block) => !hasSecret(block.text));
  return {
    kind: "ok",
    page: {
      url: webUrl,
      title: reply.title ?? "",
      blocks,
      secretBlocks: reply.blocks.length - blocks.length,
    },
  };
}
