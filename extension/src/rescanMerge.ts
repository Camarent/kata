import { mergeMarks } from "./rescan";
import { UNCHANGED_SKIP_REASON } from "./conceptScanPlan";
import type { ConceptScanResult, ScanChunkEvent, ScanChunkStatus } from "./conceptScan";
import type { ScanStatePart } from "./scanStateStore";

/** The page key: the URL without its fragment (the core keys classifications by it). */
export function pageKeyOf(url: string): string {
  const page = new URL(url);
  page.hash = "";
  return page.toString();
}

/** True when `url` is the page `pageKey` (the URL without its fragment); an unparsable url is another page. */
export function isSamePage(url: string, pageKey: string): boolean {
  try {
    return pageKeyOf(url) === pageKey;
  } catch {
    return false;
  }
}

/**
 * 32-bit FNV-1a hash of the block texts, as hex. The JSON array keeps texts apart (["a b"] and ["a", "b"] differ).
 * A hash collision would skip one rescan of a changed page; the chance is about one in 4 billion per rescan.
 */
export function textHashOf(texts: readonly string[]): string {
  const json = JSON.stringify(texts);
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i += 1) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * The page block id each chunk of a rescan is stored under (index = chunk id). A chunk that did not fail takes its
 * fresh id. A failed chunk keeps the id its old blocks were stored under: its fresh id when the old scan had that
 * block; else its old id when the fresh page no longer has that block (same chunk, edited text); else its fresh id.
 */
export function keptBlockIds(fresh: readonly string[], old: readonly string[], next: ConceptScanResult): string[] {
  const failed = new Set(next.chunks.filter((status) => status.state === "failed").map((status) => status.chunkId));
  return fresh.map((id, chunkId) => {
    if (!failed.has(chunkId) || old.includes(id)) return id;
    const oldId = old[chunkId];
    return oldId !== undefined && !fresh.includes(oldId) ? oldId : id;
  });
}

/**
 * Merges a rescan into the previous result: concepts known before keep their state, the rest take the new one.
 * A chunk that failed in the rescan, and a chunk the rescan skipped as unchanged, keep the previous blocks under
 * their id in `keptIds` (index = chunk id). An unchanged chunk also keeps the previous part state, under its new
 * index; `oldIds` (index = previous chunk id) finds that state.
 */
export function mergeScanResult(
  prev: ConceptScanResult,
  next: ConceptScanResult,
  keptIds: readonly string[],
  oldIds: readonly string[],
): ConceptScanResult {
  const carriedBlockIds = new Set<string>();
  for (const status of next.chunks) {
    const blockId = keptIds[status.chunkId];
    const carried = status.state === "failed" || status.reason === UNCHANGED_SKIP_REASON;
    if (carried && blockId !== undefined) carriedBlockIds.add(blockId);
  }
  const nextBlockIds = new Set(next.blocks.map((block) => block.blockId));
  const kept = prev.blocks.filter((block) => carriedBlockIds.has(block.blockId) && !nextBlockIds.has(block.blockId));
  const allBlocks = [...next.blocks, ...kept];
  const merged = mergeMarks(
    prev.blocks.flatMap((block) => block.concepts),
    allBlocks.flatMap((block) => block.concepts),
  );
  let at = 0;
  const blocks = allBlocks.map((block) => ({
    ...block,
    concepts: block.concepts.map(() => merged[at++]),
  }));
  const chunks = next.chunks.map((status) => {
    if (status.reason !== UNCHANGED_SKIP_REASON) return status;
    const oldIndex = oldIds.indexOf(keptIds[status.chunkId] ?? "");
    const prior = oldIndex < 0 ? undefined : prev.chunks[oldIndex];
    return prior === undefined ? status : { ...prior, chunkId: status.chunkId };
  });
  return { ...next, blocks, chunks };
}

/**
 * Puts a chunk's event into the merged result: its status always follows the event; its blocks are replaced
 * only by a done event, so a failed retry keeps the blocks the chunk had. `oldBlockId` is the page block id
 * the chunk's blocks were scanned under; those blocks go, whatever the new block text is.
 */
export function withChunkEvent(
  last: ConceptScanResult,
  oldBlockId: string | undefined,
  event: ScanChunkEvent,
): ConceptScanResult {
  const chunks = last.chunks.map((status) =>
    status.chunkId === event.chunkId
      ? { chunkId: event.chunkId, state: event.state, reason: event.reason, code: event.code, detail: event.detail }
      : status,
  );
  if (event.state !== "done") return { ...last, chunks };
  const blocks = last.blocks.filter((item) => item.blockId !== oldBlockId).concat(event.blocks ?? []);
  return { ...last, blocks, chunks };
}

/** Copies a chunk status into the stored part shape (the optional fields only when set). */
export function partOf(status: ScanChunkStatus): ScanStatePart {
  return {
    chunkId: status.chunkId,
    state: status.state,
    ...(status.reason === undefined ? {} : { reason: status.reason }),
    ...(status.code === undefined ? {} : { code: status.code }),
  };
}
