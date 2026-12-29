import { SCAN_CHUNK_CAP } from "./config";
import type { ConceptScanPage } from "./conceptScan";
import type { ScannedPageMemory } from "./scannedPages";

/** Skip reason of a chunk the classifier never saw (cut from its request); the panel counts these apart from unpicked ones. */
export const UNSEEN_SKIP_REASON = "not seen by the classifier";

/** Skip reason of a chunk the classifier saw and did not pick. */
export const NOT_PICKED_SKIP_REASON = "not picked";

/** Skip reason of a chunk a rescan does not send because its block was on the page at the last scan. */
export const UNCHANGED_SKIP_REASON = "unchanged since the last scan";

/**
 * The chunks to extract, in page order, and the reason each other chunk is skipped. A chunk the
 * classifier never saw is skipped first, so it is not reported as merely unpicked. With `only`, a chunk whose
 * block id is not in it is skipped as unchanged, after the unseen and rejected reasons.
 */
export function planChunks(
  blocks: ConceptScanPage["blocks"],
  memory: PlanMemory,
  only?: ReadonlySet<string>,
): { run: PlannedChunk[]; skipped: { index: number; block: ConceptScanPage["blocks"][number]; reason: string }[] } {
  const run: PlannedChunk[] = [];
  const skipped: { index: number; block: ConceptScanPage["blocks"][number]; reason: string }[] = [];
  blocks.forEach((block, index) => {
    if (memory.unseen.has(block.id)) skipped.push({ index, block, reason: UNSEEN_SKIP_REASON });
    else if (memory.rejected.has(block.id)) skipped.push({ index, block, reason: NOT_PICKED_SKIP_REASON });
    else if (only !== undefined && !only.has(block.id)) skipped.push({ index, block, reason: UNCHANGED_SKIP_REASON });
    else if (run.length < SCAN_CHUNK_CAP) run.push({ index, block });
    else skipped.push({ index, block, reason: "over cap" });
  });
  return { run, skipped };
}

/** A block planned to run: its chunk index and the page block. */
export type PlannedChunk = { index: number; block: ConceptScanPage["blocks"][number] };

/** The block ids a plan skips or extracts without a job: the classifier's choices and the blocks with no concepts. */
export interface PlanMemory {
  rejected: ReadonlySet<string>;
  unseen: ReadonlySet<string>;
  empty: ReadonlySet<string>;
}

export const NO_MEMORY: ScannedPageMemory = { rejected: [], unseen: [], empty: [] };

/**
 * The plan memory of a scan. A stored classification keeps the remembered rejected and unseen blocks. A fresh
 * classification sets them from its picks and unseen; a fresh output without picks (an older core) sets none,
 * so every chunk runs. The empty blocks are always the remembered ones.
 */
export function planMemoryOf(
  blocks: ConceptScanPage["blocks"],
  classified: { cached: boolean; picks: number[] | undefined; unseen: number[] },
  remembered: ScannedPageMemory,
): PlanMemory {
  const empty = new Set(remembered.empty);
  if (classified.cached) return { rejected: new Set(remembered.rejected), unseen: new Set(remembered.unseen), empty };
  const { picks, unseen } = classified;
  return {
    rejected: new Set(
      picks === undefined ? [] : blocks.filter((_, index) => !picks.includes(index)).map((block) => block.id),
    ),
    unseen: new Set(blocks.filter((_, index) => unseen.includes(index)).map((block) => block.id)),
    empty,
  };
}
