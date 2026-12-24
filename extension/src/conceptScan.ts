import { SCAN_CHUNK_CAP, SCAN_CHUNK_HEAD_CHARS } from "./config";
import type {
  CoreClient,
  JobStatus,
  ModelhostFailureDetail,
  ScanBlockOutput,
  ScanChunkHead,
  ScanClassification,
  ScanExtractInput,
  ScanTopicCandidate,
} from "./coreClient";
import { readFailureDetail } from "./coreClientModelhost";
import { JobPollFailed, JobPollTimedOut, pollJob } from "./jobPoll";
import type { ScannedPageMemory, ScannedPageStore } from "./scannedPages";

/** The part of `CoreClient` the concept scan needs; tests pass a fake with the same methods. */
export type ConceptScanClient = Pick<
  CoreClient,
  "getClassification" | "scanClassify" | "scanExtract" | "jobStatus" | "cancelJob"
>;

/** Skip reason of a chunk the classifier never saw (cut from its request); the panel counts these apart from unpicked ones. */
export const UNSEEN_SKIP_REASON = "not seen by the classifier";

/** Skip reason of a chunk the classifier saw and did not pick. */
export const NOT_PICKED_SKIP_REASON = "not picked";

/** A page to scan: its key (URL without fragment) and its text blocks in page order. */
export interface ConceptScanPage {
  pageKey: string;
  blocks: { id: string; text: string; heading?: string }[];
}

/**
 * `waiting`: not started yet. `running`: its extract job is out. `done`: extracted.
 * `failed`: its job failed or timed out. `skipped`: not extracted (not picked, or over the cap).
 */
export type ScanChunkState = "waiting" | "running" | "done" | "failed" | "skipped";

/**
 * The state of one chunk (one text block of the page); `chunkId` is its index in the page.
 * `code` and `detail` are set only on a failed chunk whose job stored a failure code: the code and the per-provider outcomes.
 */
interface ScanChunkStatus {
  chunkId: number;
  state: ScanChunkState;
  reason?: string;
  code?: string;
  detail?: ModelhostFailureDetail[];
}

/** An extract block as the scan reports it: `blockId` is the page's block id (the DOM id), not the core's integer. */
export type ChunkBlock = Omit<ScanBlockOutput, "blockId"> & { blockId: string; heading?: string };

/** The page's topic that a chunk's concepts are filed under. */
export interface ChunkTarget {
  areaId: number;
  topicId: number;
  area: string;
  topic: string;
}

/**
 * A progress event for one chunk. `index` is its place in the page (0-based); `total` is the number of chunks
 * the scan extracts. `position` is its 1-based place among those chunks; a skipped chunk has none.
 * `done` carries the chunk's blocks, the page's topic (`target`) and, when the core reports them, the provider and model.
 */
export interface ScanChunkEvent extends ScanChunkStatus {
  index: number;
  total: number;
  position?: number;
  provider?: string;
  model?: string;
  blocks?: ChunkBlock[];
  target?: ChunkTarget;
  /** Lines the extract job could not read; set on a done event. */
  badLines?: number;
  /** Blocks the secret filter left out of the page read; set on the final event of a retried chunk. */
  secretBlocks?: number;
}

/**
 * The chunks a scan extracts, in page order: every chunk not skipped, plus `keep` (a retried skipped chunk).
 * Their count is a scan's `total`, and a chunk's 1-based place among them is its `position`.
 */
export function extractedChunks<T extends { chunkId: number; state: ScanChunkState }>(chunks: readonly T[], keep?: number): T[] {
  return chunks
    .filter((chunk) => chunk.state !== "skipped" || chunk.chunkId === keep)
    .sort((a, b) => a.chunkId - b.chunkId);
}

interface ConceptScanOptions {
  /** Delay between two `jobStatus` polls, in milliseconds. */
  pollMs: number;
  /** Time after which an unfinished job is reported as timed out, in milliseconds. */
  maxWaitMs: number;
  /** Visible taxonomy the classifier prefers; empty when the caller has none. */
  taxonomy?: { area: string; topic: string }[];
  /** Aborted by the caller to stop the scan: no further job poll starts and the scan ends with an error. */
  signal?: AbortSignal;
  /** Called on every chunk state change, in order; planned chunks start `waiting` once classification ends. */
  onChunk?: (event: ScanChunkEvent) => void;
  /** Remembers what a finished scan skipped, so a repeat scan plans the same chunks. Absent: every chunk runs. */
  pages?: ScannedPageStore;
}

/** Result of a concept scan: the page's topic, the extracted concepts per block and each chunk's state. */
export interface ConceptScanResult {
  areaId: number;
  topicId: number;
  area: string;
  topic: string;
  blocks: ChunkBlock[];
  chunks: ScanChunkStatus[];
  /** Sum of the extract outputs' `bad_lines`. */
  badLines: number;
}

/**
 * A failed scan: `error` is the reason, never a thrown exception. `code` and `detail` are set only when
 * the failed job stored a failure code, as a failed chunk's are. `jobId` and `time` are set when the scan
 * ended on a failed job: its id and the ISO time it was reported failed. `cancelled` is true when the
 * caller aborted the scan; a failed scan never has it.
 */
export interface ConceptScanError {
  error: string;
  code?: string;
  detail?: ModelhostFailureDetail[];
  jobId?: number;
  time?: string;
  cancelled?: true;
}

/** Thrown by `waitForOutput` when a job runs past `maxWaitMs`; the chunk fails on it, the user retries it. */
class JobTimedOut extends Error {}

/**
 * Thrown by `waitForOutput` when a job failed. `failure` holds the stored `code` and `detail` when the job
 * stored a failure code; it is empty otherwise.
 */
class JobFailed extends Error {
  readonly failure: Pick<ScanChunkStatus, "code" | "detail">;
  /** Id of the job that failed. */
  readonly jobId: number;
  /** ISO time the job was reported failed. */
  readonly time: string;

  constructor(output: Record<string, unknown> | null | undefined, jobId: number) {
    super("job failed");
    const code = output?.error;
    this.failure = typeof code === "string" ? { code, detail: readFailureDetail(output?.detail) } : {};
    this.jobId = jobId;
    this.time = new Date().toISOString();
  }
}

/** The stored failure code and detail of a job error; empty when the error is not a failed job or the job stored none. */
export function jobFailureFields(err: unknown): Pick<ScanChunkStatus, "code" | "detail"> {
  return err instanceof JobFailed ? err.failure : {};
}

/**
 * Poll one job until it is done and return its stored output.
 * Throws with the reason when the job failed, has no output or runs past `maxWaitMs`.
 */
async function waitForOutput(
  client: ConceptScanClient,
  jobId: number,
  opts: ConceptScanOptions,
): Promise<Record<string, unknown>> {
  let status: JobStatus;
  try {
    status = await pollJob(client, jobId, opts.pollMs, opts.maxWaitMs, { signal: opts.signal });
  } catch (err) {
    if (err instanceof JobPollFailed) throw new JobFailed(err.status.output, jobId);
    if (err instanceof JobPollTimedOut) throw new JobTimedOut("timed out");
    throw err;
  }
  if (!status.output) throw new Error("job has no output");
  return status.output;
}

/**
 * Queue one job with `queue` and poll it to its stored output (see `waitForOutput`). An aborted scan
 * queues nothing more. A job the abort leaves open is cancelled once, best effort: a failed cancel
 * changes nothing else. A job that reported its own failure has ended and is not cancelled. A job that
 * has not ended and the abort has not reached yet (it timed out or its status poll threw before the
 * Stop) stays in `openJobs`, so the scan's abort path cancels it at the Stop.
 */
async function runJob(
  client: ConceptScanClient,
  opts: ConceptScanOptions,
  queue: () => Promise<number>,
  openJobs?: Set<number>,
): Promise<Record<string, unknown>> {
  let jobId: number | undefined;
  let ended = false;
  try {
    if (opts.signal?.aborted) throw new Error("scan cancelled");
    jobId = await queue();
    openJobs?.add(jobId);
    const output = await waitForOutput(client, jobId, opts);
    ended = true;
    return output;
  } catch (err) {
    ended = err instanceof JobFailed;
    throw err;
  } finally {
    if (jobId !== undefined && (ended || opts.signal?.aborted === true)) {
      // An ended job, or one the abort cancels right here, leaves the scan's open set.
      openJobs?.delete(jobId);
      if (!ended) await cancelQuietly(client, jobId);
    }
  }
}

/** Cancel a job of an aborted scan; a rejected cancel is dropped, the scan's own result is what the caller sees. */
async function cancelQuietly(client: ConceptScanClient, jobId: number): Promise<void> {
  try {
    await client.cancelJob(jobId);
  } catch {
    // Best effort: the job may have ended already, and the scan's error must not change.
  }
}

/** Cancel every job the scan still has open when an abort ends it; best effort, a failed cancel changes nothing else. */
async function cancelOpenJobs(client: ConceptScanClient, openJobs: Set<number>): Promise<void> {
  await Promise.allSettled([...openJobs].map((jobId) => cancelQuietly(client, jobId)));
}

/** Read a classify output into a classification; a malformed field throws. */
function readClassification(out: Record<string, unknown>): ScanClassification {
  const { areaId, topicId, area, topic, candidates } = out;
  if (typeof areaId !== "number" || typeof topicId !== "number") throw new Error("bad classification ids");
  if (typeof area !== "string" || typeof topic !== "string") throw new Error("bad classification names");
  if (!Array.isArray(candidates)) throw new Error("bad classification candidates");
  // A candidate the core sent without a numeric topic id is ignored; the scan goes on without it.
  const list: ScanTopicCandidate[] = candidates.flatMap((c: unknown): ScanTopicCandidate[] => {
    const item = c as { topicId?: unknown; area?: unknown; topic?: unknown };
    if (typeof item.topicId !== "number" || typeof item.area !== "string" || typeof item.topic !== "string") return [];
    return [{ topic_id: item.topicId, area: item.area, topic: item.topic }];
  });
  return { area_id: areaId, topic_id: topicId, area, topic, candidates: list };
}

/** The chunk ids the classifier picked as teaching; undefined when the output has no `picks` (no classify ran). */
function readPicks(out: Record<string, unknown>): number[] | undefined {
  const picks = out.picks;
  if (!Array.isArray(picks)) return undefined;
  return picks.filter((pick): pick is number => typeof pick === "number");
}

/** The chunk ids the classifier never saw (cut from its request); empty when the output has no `unseen`. */
function readUnseen(out: Record<string, unknown>): number[] {
  const unseen = out.unseen;
  if (!Array.isArray(unseen)) return [];
  return unseen.filter((id): id is number => typeof id === "number");
}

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

/**
 * Classify the page from its heads, or reuse the stored classification. `cached` tells which: a stored
 * classification carries no picks, so its plan memory comes from the store.
 */
async function classifyPage(
  client: ConceptScanClient,
  page: ConceptScanPage,
  opts: ConceptScanOptions,
  openJobs?: Set<number>,
): Promise<{ classification: ScanClassification; cached: boolean; picks: number[] | undefined; unseen: number[] }> {
  const cached = await client.getClassification(page.pageKey);
  if (cached !== null) return { classification: cached, cached: true, picks: undefined, unseen: [] };
  const chunks: ScanChunkHead[] = page.blocks.map((block, index) => ({
    id: index,
    head: block.text.slice(0, SCAN_CHUNK_HEAD_CHARS),
  }));
  const out = await runJob(
    client,
    opts,
    () => client.scanClassify(page.pageKey, chunks, JSON.stringify(opts.taxonomy ?? [])),
    openJobs,
  );
  return { classification: readClassification(out), cached: false, picks: readPicks(out), unseen: readUnseen(out) };
}

/**
 * The chunks to extract, in page order, and the reason each other chunk is skipped. A chunk the
 * classifier never saw is skipped first, so it is not reported as merely unpicked.
 */
function planChunks(
  blocks: ConceptScanPage["blocks"],
  memory: PlanMemory,
): { run: PlannedChunk[]; skipped: { index: number; block: ConceptScanPage["blocks"][number]; reason: string }[] } {
  const run: PlannedChunk[] = [];
  const skipped: { index: number; block: ConceptScanPage["blocks"][number]; reason: string }[] = [];
  blocks.forEach((block, index) => {
    if (memory.unseen.has(block.id)) skipped.push({ index, block, reason: UNSEEN_SKIP_REASON });
    else if (memory.rejected.has(block.id)) skipped.push({ index, block, reason: NOT_PICKED_SKIP_REASON });
    else if (run.length < SCAN_CHUNK_CAP) run.push({ index, block });
    else skipped.push({ index, block, reason: "over cap" });
  });
  return { run, skipped };
}

/** A block planned to run: its chunk index and the page block. */
type PlannedChunk = { index: number; block: ConceptScanPage["blocks"][number] };

/** The block ids a plan skips or extracts without a job: the classifier's choices and the blocks with no concepts. */
interface PlanMemory {
  rejected: ReadonlySet<string>;
  unseen: ReadonlySet<string>;
  empty: ReadonlySet<string>;
}

const NO_MEMORY: ScannedPageMemory = { rejected: [], unseen: [], empty: [] };

/**
 * The plan memory of a scan. A stored classification keeps the remembered rejected and unseen blocks. A fresh
 * classification sets them from its picks and unseen; a fresh output without picks (an older core) sets none,
 * so every chunk runs. The empty blocks are always the remembered ones.
 */
function planMemoryOf(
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

/** The output of one extracted chunk: its blocks, its bad lines and, when the core reports them, the provider and model. */
type ChunkExtract = { blocks: ChunkBlock[]; badLines: number; noConcepts: boolean } & { provider?: string; model?: string };

/** The extract of a block the scan remembers as having no concepts: no job runs for it. */
const NO_CONCEPTS_EXTRACT: ChunkExtract = { blocks: [], badLines: 0, noConcepts: true };

/** Extract jobs a scan keeps in flight at once. The worker and relay cap the real parallelism; a larger window only queues jobs. */
export const SCAN_EXTRACT_WINDOW = 4;

/** The settled extract of one chunk, or the error it threw. */
type ChunkOutcome = { index: number; blockId: string } & ({ ok: true; extract: ChunkExtract } | { ok: false; error: unknown });

/**
 * Extract the concepts of one chunk (one page block) under `target`. Throws with the reason when the
 * chunk fails or is aborted; the caller emits the chunk's events.
 */
export async function extractConceptChunk(
  client: ConceptScanClient,
  target: ChunkTarget,
  pageKey: string,
  index: number,
  block: ConceptScanPage["blocks"][number],
  opts: ConceptScanOptions,
  openJobs?: Set<number>,
): Promise<ChunkExtract> {
  // The core's block id is the chunk index; the page block id (a content hash) is the block_hash.
  const input: ScanExtractInput = {
    ...target,
    pageKey,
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
  return { blocks, badLines: readBadLines(out), noConcepts, ...readProvenance(out) };
}

/** The memory of a page; a store that fails to read leaves the scan planned as a first scan, every chunk runs. */
async function readMemory(pages: ScannedPageStore | undefined, pageKey: string): Promise<ScannedPageMemory> {
  if (pages === undefined) return NO_MEMORY;
  try {
    return (await pages.read(pageKey)) ?? NO_MEMORY;
  } catch {
    // Best effort: the scan goes on without memory, as a first scan does.
    return NO_MEMORY;
  }
}

/** Keeps what a finished scan skipped; a failed write only means the next scan of the page runs every chunk. */
async function rememberScan(pages: ScannedPageStore | undefined, pageKey: string, memory: ScannedPageMemory): Promise<void> {
  if (pages === undefined) return;
  try {
    await pages.write(pageKey, memory);
  } catch {
    // Best effort: the next scan of this page runs every chunk, as a first scan does.
  }
}

/** The block ids a plan skipped for one reason. */
function blockIdsSkipped(skipped: { block: ConceptScanPage["blocks"][number]; reason: string }[], reason: string): string[] {
  return skipped.filter((item) => item.reason === reason).map((item) => item.block.id);
}

/**
 * Scan one page: classify it by heads (or reuse the stored classification), then extract the
 * concepts of the picked chunks, up to `SCAN_EXTRACT_WINDOW` jobs in flight and `SCAN_CHUNK_CAP` chunks. A failed or timed-out
 * chunk is reported as `failed` and the scan goes on; an abort ends the scan. Never throws:
 * a failing classify step or an abort returns `{ error }`.
 */
export async function runConceptScan(
  client: ConceptScanClient,
  page: ConceptScanPage,
  opts: ConceptScanOptions,
): Promise<ConceptScanResult | ConceptScanError> {
  // The total is the number of chunks the plan extracts; it is known only after classification, so 0 until then.
  let total = 0;
  // The 1-based place of each planned chunk, by chunk index; set with the plan.
  const positions = new Map<number, number>();
  const chunks: ScanChunkStatus[] = [];
  // Job ids the scan queued and that have not ended; the abort path cancels them.
  const openJobs = new Set<number>();
  const emit = (index: number, state: ScanChunkState, extra: Omit<ScanChunkEvent, "chunkId" | "state" | "index" | "total" | "position"> = {}): void => {
    const status: ScanChunkStatus = { chunkId: index, state };
    if (extra.reason !== undefined) status.reason = extra.reason;
    if (extra.code !== undefined) status.code = extra.code;
    if (extra.detail !== undefined) status.detail = extra.detail;
    chunks[index] = status;
    const position = positions.get(index);
    opts.onChunk?.({ ...status, index, total, ...(position === undefined ? {} : { position }), ...extra });
  };
  // What the scan keeps for the page; set once the plan's empty blocks are known. Before that, the store already
  // holds what the scan learned (the classifier's choice), so an end there keeps nothing more.
  let kept: { rejected: ReadonlySet<string>; unseen: ReadonlySet<string>; empty: Set<string> } | undefined;
  try {
    const remembered = await readMemory(opts.pages, page.pageKey);
    const classified = await classifyPage(client, page, opts, openJobs);
    const { classification } = classified;
    if (typeof classification.area_id !== "number") throw new Error("classification has no area id");
    const target = {
      areaId: classification.area_id,
      topicId: classification.topic_id,
      area: classification.area,
      topic: classification.topic,
    };

    const memory = planMemoryOf(page.blocks, classified, remembered);
    // The core stores the classification at classify time, without the picks. They are stored here too,
    // so that a scan stopped before its end does not lose them.
    if (!classified.cached) {
      await rememberScan(opts.pages, page.pageKey, {
        rejected: [...memory.rejected],
        unseen: [...memory.unseen],
        empty: [...memory.empty],
      });
    }
    const plan = planChunks(page.blocks, memory);
    total = plan.run.length;
    plan.run.forEach(({ index }, rank) => positions.set(index, rank + 1));
    for (const { index } of plan.run) emit(index, "waiting");
    for (const { index, reason } of plan.skipped) emit(index, "skipped", { reason });
    const blocks: ChunkBlock[] = [];
    let badLines = 0;
    // The blocks whose extract found no concepts; a repeat scan runs no job for them. A remembered block that
    // is still on the page stays listed, also when this scan did not reach it (over cap).
    const empty = new Set(page.blocks.map((block) => block.id).filter((id) => memory.empty.has(id)));
    kept = { rejected: memory.rejected, unseen: memory.unseen, empty };
    // Jobs run in a window; each outcome is reported in chunk order, so events and blocks keep page order.
    const inFlight = new Map<number, Promise<number>>();
    // An abort ends the scan only after every open extract has cancelled its own job.
    const abortWindow = async (): Promise<never> => {
      await Promise.allSettled(inFlight.values());
      throw new Error("scan cancelled");
    };
    const outcomes = new Map<number, ChunkOutcome>();
    const entries = plan.run.entries();
    const settle = (
      position: number,
      index: number,
      block: ConceptScanPage["blocks"][number],
    ): Promise<number> =>
      (memory.empty.has(block.id)
        ? Promise.resolve(NO_CONCEPTS_EXTRACT)
        : extractConceptChunk(client, target, page.pageKey, index, block, opts, openJobs)
      )
        .then(
          (extract): ChunkOutcome => ({ index, blockId: block.id, ok: true, extract }),
          (error: unknown): ChunkOutcome => ({ index, blockId: block.id, ok: false, error }),
        )
        .then((outcome) => {
          outcomes.set(position, outcome);
          inFlight.delete(position);
          return position;
        });
    const reportChunk = (outcome: ChunkOutcome): void => {
      try {
        if (!outcome.ok) throw outcome.error;
        // Push only after the done event lands: a throwing onChunk marks the chunk failed, and its blocks stay out.
        const { noConcepts, ...delivered } = outcome.extract;
        emit(outcome.index, "done", { ...delivered, target });
        if (noConcepts) empty.add(outcome.blockId);
        blocks.push(...outcome.extract.blocks);
        badLines += outcome.extract.badLines;
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        const reason = err instanceof Error ? err.message : String(err);
        emit(outcome.index, "failed", { reason, ...jobFailureFields(err) });
      }
    };
    let reported = 0;
    while (reported < plan.run.length) {
      while (inFlight.size < SCAN_EXTRACT_WINDOW) {
        const next = entries.next();
        if (next.done) break;
        const [position, { index, block }] = next.value;
        if (opts.signal?.aborted) await abortWindow();
        emit(index, "running");
        inFlight.set(position, settle(position, index, block));
      }
      await Promise.race(inFlight.values());
      let ready = outcomes.get(reported);
      while (ready !== undefined) {
        if (opts.signal?.aborted) await abortWindow();
        reportChunk(ready);
        reported += 1;
        ready = outcomes.get(reported);
      }
    }

    await rememberScan(opts.pages, page.pageKey, {
      rejected: blockIdsSkipped(plan.skipped, NOT_PICKED_SKIP_REASON),
      unseen: blockIdsSkipped(plan.skipped, UNSEEN_SKIP_REASON),
      empty: [...empty],
    });
    return { ...target, blocks, chunks, badLines };
  } catch (err) {
    // An early end keeps the empty blocks found so far, so a repeat scan runs no job for them.
    if (kept !== undefined) {
      await rememberScan(opts.pages, page.pageKey, {
        rejected: [...kept.rejected],
        unseen: [...kept.unseen],
        empty: [...kept.empty],
      });
    }
    // The abort path: every job the scan queued and that has not ended gets one cancelJob, also one
    // that timed out or whose status poll threw before the Stop.
    if (opts.signal?.aborted) await cancelOpenJobs(client, openJobs);
    const failure = jobFailureFields(err);
    const job = err instanceof JobFailed ? { jobId: err.jobId, time: err.time } : {};
    const cancelled: { cancelled?: true } = opts.signal?.aborted ? { cancelled: true } : {};
    return { error: err instanceof Error ? err.message : String(err), ...job, ...failure, ...cancelled };
  }
}
