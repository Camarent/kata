/**
 * The page graph read in parts: a page text splits at blank lines into parts of at most GRAPH_PART_MAX_BYTES,
 * each part is one scan.graph job, at most GRAPH_PART_CONCURRENCY run at once. Stop cancels the open jobs.
 */

import type { CoreClient, JobStatus } from "./coreClient";
import type { ScanGraphInput } from "./coreClientGraph";
import { pollJob } from "./jobPoll";

/** Largest graph part in UTF-8 bytes; a single paragraph longer than this is a part of its own. */
export const GRAPH_PART_MAX_BYTES = 3000;

/** Most scan.graph part jobs in flight at once. */
export const GRAPH_PART_CONCURRENCY = 4;

/** The core calls one graph read makes: queue a part, poll it, read its output, cancel it on Stop. */
type GraphPartsClient = Pick<CoreClient, "scanGraph" | "jobStatus" | "cancelJob">;

/** Outcome of one part: done with its bad lines, failed (its job or its queue request), or cancelled by Stop or a newer read. */
type GraphPartResult =
  | { kind: "done"; input: ScanGraphInput; badLines: number }
  | { kind: "failed"; input: ScanGraphInput }
  | { kind: "cancelled"; input: ScanGraphInput };

/** One graph read of a scan: its abort (Stop), its open part jobs and the match jobs its finished parts queued. */
export interface GraphRead {
  readonly signal: AbortSignal;
  /** True once Stop ended this read. */
  stopped(): boolean;
  /** True while the read may still queue parts: not stopped, and still the latest read. */
  live(): boolean;
  /** Records a part job the poll now owns; Stop cancels it. */
  opened(jobId: number): void;
  /** Drops a part job whose poll ended. */
  closed(jobId: number): void;
  /** Keeps the match jobs of a finished part; a finished part after Stop cancels them at once. */
  finishedParts(matchJobIds: readonly number[]): void;
  /** Cancels one job the read queued and does not poll (a queue request that answered after Stop). */
  cancelJob(jobId: number): void;
  /** Aborts the read: every open part job and every kept match job gets one cancelJob. */
  stop(): void;
}

/**
 * Splits a page text at blank lines. Each part keeps its trailing blank line, so the parts joined with ""
 * give the text back. Paragraphs share a part while it stays within GRAPH_PART_MAX_BYTES.
 */
export function splitGraphParts(text: string): string[] {
  const encoder = new TextEncoder();
  const paragraphs = text.split(/(?<=\n[ \t]*\n)/);
  const parts: string[] = [];
  let current = "";
  let currentBytes = 0;
  for (const paragraph of paragraphs) {
    const paragraphBytes = encoder.encode(paragraph).length;
    if (current !== "" && currentBytes + paragraphBytes > GRAPH_PART_MAX_BYTES) {
      parts.push(current);
      current = "";
      currentBytes = 0;
    }
    current += paragraph;
    currentBytes += paragraphBytes;
  }
  parts.push(current);
  return parts;
}

/** Starts a graph read; `isCurrent` says whether a newer scan or read replaced this one. */
export function startGraphRead(client: Pick<CoreClient, "cancelJob">, isCurrent: () => boolean): GraphRead {
  const controller = new AbortController();
  const openJobs = new Set<number>();
  const matchJobIds: number[] = [];
  // A cancel that fails leaves the job to the core's own expiry; Stop itself never throws.
  const cancel = (jobId: number): void => {
    client.cancelJob(jobId).catch(() => undefined);
  };
  return {
    signal: controller.signal,
    stopped: () => controller.signal.aborted,
    live: () => !controller.signal.aborted && isCurrent(),
    opened: (jobId) => {
      openJobs.add(jobId);
    },
    closed: (jobId) => {
      openJobs.delete(jobId);
    },
    finishedParts: (ids) => {
      if (controller.signal.aborted) {
        for (const id of ids) cancel(id);
        return;
      }
      matchJobIds.push(...ids);
    },
    cancelJob: cancel,
    stop: () => {
      if (controller.signal.aborted) return;
      controller.abort();
      for (const jobId of openJobs) cancel(jobId);
      openJobs.clear();
      for (const jobId of matchJobIds.splice(0)) cancel(jobId);
    },
  };
}

/** Reads `bad_lines` and `match_job_ids` of a finished scan.graph job; a missing field counts as none. */
function outputOf(status: JobStatus): { badLines: number; matchJobIds: number[] } {
  const output = status.output ?? {};
  const badLines = typeof output.bad_lines === "number" ? output.bad_lines : 0;
  const ids = Array.isArray(output.match_job_ids) ? output.match_job_ids : [];
  return { badLines, matchJobIds: ids.filter((id): id is number => typeof id === "number") };
}

async function runGraphPart(
  client: GraphPartsClient,
  input: ScanGraphInput,
  read: GraphRead,
  timing: { pollMs: number; maxWaitMs: number },
): Promise<GraphPartResult> {
  if (!read.live()) return { kind: "cancelled", input };
  let jobId: number;
  try {
    jobId = await client.scanGraph(input);
  } catch {
    return { kind: "failed", input };
  }
  if (read.stopped()) {
    read.cancelJob(jobId);
    return { kind: "cancelled", input };
  }
  read.opened(jobId);
  try {
    const status = await pollJob(client, jobId, timing.pollMs, timing.maxWaitMs, { signal: read.signal });
    read.closed(jobId);
    const { badLines, matchJobIds } = outputOf(status);
    read.finishedParts(matchJobIds);
    return { kind: "done", input, badLines };
  } catch {
    read.closed(jobId);
    return read.stopped() ? { kind: "cancelled", input } : { kind: "failed", input };
  }
}

/**
 * Queues one scan.graph job per input, at most GRAPH_PART_CONCURRENCY at a time, and waits for all of them.
 * Once the read is stopped or replaced, no further part is queued.
 */
export async function runGraphParts(
  client: GraphPartsClient,
  inputs: readonly ScanGraphInput[],
  read: GraphRead,
  timing: { pollMs: number; maxWaitMs: number },
): Promise<GraphPartResult[]> {
  const results: GraphPartResult[] = [];
  const queue = inputs.values();
  const worker = async (): Promise<void> => {
    for (const input of queue) results.push(await runGraphPart(client, input, read, timing));
  };
  await Promise.all(Array.from({ length: Math.min(GRAPH_PART_CONCURRENCY, inputs.length) }, worker));
  return results;
}
