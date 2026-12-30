import type { ScanBlockOutput, ScanExtractInput } from "./coreClient";
import type { ChunkBlock, ChunkTarget, ConceptScanClient, ConceptScanOptions, ConceptScanPage } from "./conceptScan";
import { runJob } from "./conceptScanJobs";
import { readJobUsage, type ScanJobUsageRow } from "./scanUsage";

/** Drop concepts flagged ignored (defensive: the core already filters them). */
function withoutIgnored(blocks: ScanBlockOutput[]): ScanBlockOutput[] {
  return blocks.map((block) => ({
    ...block,
    concepts: block.concepts.filter((item) => {
      const state: string = item.state;
      const flagged = (item as { ignored?: boolean }).ignored === true;
      return state !== "ignored" && !flagged;
    }),
  }));
}

/**
 * Read the blocks of an extract output for one chunk. The chunk was sent as the single core block `sentId`
 * with page block id `blockHash`; each output block must carry that `sentId`, and maps to `blockHash`.
 * A missing list, or a block id other than the sent one, throws.
 */
function readBlocks(
  out: Record<string, unknown>,
  sentId: number,
  source: ConceptScanPage["blocks"][number],
): ChunkBlock[] {
  const blocks = out.blocks;
  if (!Array.isArray(blocks)) throw new Error("bad extraction output");
  const heading = source.heading === undefined ? {} : { heading: source.heading };
  return withoutIgnored(blocks as ScanBlockOutput[]).map((block) => {
    if (block.blockId !== sentId) throw new Error("bad extraction block id");
    return { ...block, blockId: source.id, ...heading };
  });
}

/** The provider and model an extract output names, when the core reports them. */
function readProvenance(out: Record<string, unknown>): { provider?: string; model?: string } {
  const provenance: { provider?: string; model?: string } = {};
  if (typeof out.provider === "string") provenance.provider = out.provider;
  if (typeof out.model === "string") provenance.model = out.model;
  return provenance;
}

/** Extract one chunk with one job; a job that times out throws, and the user's Retry button is the retry. */
async function extractChunk(
  client: ConceptScanClient,
  input: ScanExtractInput,
  opts: ConceptScanOptions,
  openJobs?: Set<number>,
): Promise<Record<string, unknown>> {
  return runJob(client, opts, () => client.scanExtract(input), openJobs);
}

/** The lines an extract output could not read (`bad_lines`); 0 when the output does not count any. */
function readBadLines(out: Record<string, unknown>): number {
  return typeof out.bad_lines === "number" ? out.bad_lines : 0;
}

/** The ids of the match jobs an extract queued (`match_job_ids`); none when the output has no such list. */
function readMatchJobIds(out: Record<string, unknown>): number[] {
  const ids = Array.isArray(out.match_job_ids) ? out.match_job_ids : [];
  return ids.filter((id): id is number => typeof id === "number");
}

/** Where one chunk extract sits: the page's URL and title, and the chunk's part (0-based index among the scan's chunks, and their count). */
export type ChunkPlace = Pick<ScanExtractInput, "url" | "title" | "part">;

/**
 * The output of one extracted chunk: its blocks, its bad lines, the match jobs it queued and, when the core
 * reports them, the provider and model and the job's usage rows (absent when the output has no usable list).
 */
export type ChunkExtract = { blocks: ChunkBlock[]; badLines: number; noConcepts: boolean; matchJobIds: number[] } & {
  provider?: string;
  model?: string;
  usage?: ScanJobUsageRow[];
};

/** The extract of a block the scan remembers as having no concepts: no job runs for it. */
export const NO_CONCEPTS_EXTRACT: ChunkExtract = { blocks: [], badLines: 0, noConcepts: true, matchJobIds: [] };

/** The part of a chunk extract the panel gets; the match job ids stay with the scan that cancels them. */
export function deliveredOf(extract: ChunkExtract): Omit<ChunkExtract, "noConcepts" | "matchJobIds" | "usage"> {
  const { blocks, badLines, provider, model } = extract;
  return { blocks, badLines, ...(provider === undefined ? {} : { provider }), ...(model === undefined ? {} : { model }) };
}

/**
 * Extract the concepts of one chunk (one page block) under `target`. Throws with the reason when the
 * chunk fails or is aborted; the caller emits the chunk's events. `place` is the page's URL and title and the
 * chunk's part; without it the key stands as the URL, the title is empty and the chunk is the only part.
 */
export async function extractConceptChunk(
  client: ConceptScanClient,
  target: ChunkTarget,
  pageKey: string,
  index: number,
  block: ConceptScanPage["blocks"][number],
  opts: ConceptScanOptions,
  openJobs?: Set<number>,
  place: ChunkPlace = { url: pageKey, title: "", part: { index: 0, total: 1 } },
): Promise<ChunkExtract> {
  // The core's block id is the chunk index; the page block id (a content hash) is the block_hash.
  const input: ScanExtractInput = {
    ...target,
    pageKey,
    url: place.url,
    title: place.title,
    part: place.part,
    blocks: [{ id: index, text: block.text, blockHash: block.id }],
    known: [],
  };
  const out = await extractChunk(client, input, opts, openJobs);
  const read = readBlocks(out, index, block);
  const noConcepts = read.some((chunkBlock) => chunkBlock.noConcepts === true);
  const blocks = read.map(({ noConcepts: _noConcepts, ...chunkBlock }) => ({
    ...chunkBlock,
    concepts: chunkBlock.concepts.map((item) => ({ ...item, sources: [pageKey] })),
  }));
  const usage = readJobUsage(out);
  return {
    blocks,
    badLines: readBadLines(out),
    noConcepts,
    matchJobIds: readMatchJobIds(out),
    ...readProvenance(out),
    ...(usage === undefined ? {} : { usage }),
  };
}
