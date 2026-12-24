import type { ScanChunkEvent } from "../../src/conceptScan";
import { createConceptScanner } from "../../src/backgroundRescan";
import { readPage } from "../../src/pageRead";
import type { ChromeLike } from "../../src/messages";
import type { Session } from "../../src/types";

/**
 * Reads the tab's page through pageRead, then scans its blocks: the two steps a tab's scan takes. A refused read
 * gives the scan error the scanner gives for it, and no core request is sent.
 */
export async function scanPageOf(
  api: ChromeLike,
  scanner: ReturnType<typeof createConceptScanner>,
  session: Session,
  tabId: number,
  pageKey: string,
  signal?: AbortSignal,
  onChunk?: (event: ScanChunkEvent) => void,
) {
  const read = await readPage(api, tabId);
  if (read.kind === "refused")
    return {
      error: `page cannot be scanned: ${read.refusal}`,
      code: read.refusal,
    };
  return scanner.scanBlocks(
    session,
    tabId,
    pageKey,
    read.page,
    signal,
    onChunk,
  );
}
