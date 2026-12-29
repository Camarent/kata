import { SCAN_CANCELLED } from "./config";
import type { JobStatus } from "./coreClient";
import { readFailureDetail } from "./coreClientModelhost";
import { JobPollFailed, JobPollTimedOut, pollJob } from "./jobPoll";
import type { ConceptScanClient, ConceptScanOptions, ScanChunkStatus } from "./conceptScan";

/** Thrown by `waitForOutput` when a job runs past `maxWaitMs`; the chunk fails on it, the user retries it. */
class JobTimedOut extends Error {}

/**
 * Thrown by `waitForOutput` when a job failed. `failure` holds the stored `code` and `detail` when the job
 * stored a failure code; it is empty otherwise.
 */
export class JobFailed extends Error {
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
export async function runJob(
  client: ConceptScanClient,
  opts: ConceptScanOptions,
  queue: () => Promise<number>,
  openJobs?: Set<number>,
): Promise<Record<string, unknown>> {
  let jobId: number | undefined;
  let ended = false;
  try {
    if (opts.signal?.aborted) throw new Error(SCAN_CANCELLED);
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
export async function cancelOpenJobs(client: ConceptScanClient, openJobs: Set<number>): Promise<void> {
  await Promise.allSettled([...openJobs].map((jobId) => cancelQuietly(client, jobId)));
}

/**
 * Cancel the match jobs a scan kept from its finished extracts, once each: the set is emptied first, so a
 * later Stop or fatal end cancels nothing twice. Best effort, like `cancelOpenJobs`.
 */
export async function cancelMatchJobs(client: ConceptScanClient, matchJobs: Set<number>): Promise<void> {
  const ids = [...matchJobs];
  matchJobs.clear();
  await Promise.allSettled(ids.map((jobId) => cancelQuietly(client, jobId)));
}
