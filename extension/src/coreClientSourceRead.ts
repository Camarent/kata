/**
 * Core client calls for a source read: queue a read of one source for one track, then poll its job
 * until the rows come back. Each function takes the CoreClient and goes through its one request path.
 */

import { POLL_MS, SOURCE_READ_MAX_WAIT_MS } from "./config";
import type { CoreClient, JobStatus } from "./coreClient";
import { CoreHttpError } from "./coreClientErrors";
import type { TrackTreeInput } from "./trackTree";

/** Longest source text a read takes, in characters; the core answers a longer body with 413. */
export const SOURCE_READ_MAX_CHARS = 30000;

/** The client calls a source read makes: queue the job, then poll it. */
export type SourceReadClient = Pick<CoreClient, "request" | "jobStatus">;

/** Poll interval and wait limit of one source read, in milliseconds. */
export interface SourceReadWait {
  pollMs: number;
  maxWaitMs: number;
}

/** Queue a source read of `body` for a track; returns the id of the job to poll. */
export async function startSourceRead(client: SourceReadClient, trackId: number, body: string): Promise<number> {
  const res = await client.request<{ job_id: unknown }>(
    "POST",
    `/v1/tracks/${encodeURIComponent(trackId)}/source-reads`,
    { body },
  );
  if (typeof res.job_id !== "number") throw new Error("source read answer has no numeric job_id");
  return res.job_id;
}

/**
 * Read one source for a track: queue the read, wait for its job and return the rows as tree input.
 * Throws `CoreHttpError(502, code)` when the job failed, `CoreHttpError(504, "relay_timeout")` when it
 * runs past the wait limit, and an `Error` when a row is malformed.
 */
export async function readTrackSource(
  client: SourceReadClient,
  trackId: number,
  body: string,
  opts: Partial<SourceReadWait> = {},
): Promise<TrackTreeInput[]> {
  const jobId = await startSourceRead(client, trackId, body);
  const output = await waitForSourceRead(client, jobId, {
    pollMs: opts.pollMs ?? POLL_MS,
    maxWaitMs: opts.maxWaitMs ?? SOURCE_READ_MAX_WAIT_MS,
  });
  return readRows(output);
}

/** Poll one job until it is done and return its stored output; throws when it failed or ran past the wait. */
async function waitForSourceRead(
  client: SourceReadClient,
  jobId: number,
  wait: SourceReadWait,
): Promise<Record<string, unknown>> {
  const started = Date.now();
  for (;;) {
    const status: JobStatus = await client.jobStatus(jobId);
    if (status.status === "done") {
      if (!status.output) throw new Error("source read job has no output");
      return status.output;
    }
    if (status.status === "failed") {
      const code = status.output?.error;
      throw new CoreHttpError(502, typeof code === "string" ? code : undefined);
    }
    if (Date.now() - started >= wait.maxWaitMs) throw new CoreHttpError(504, "relay_timeout");
    await new Promise<void>((resolve) => setTimeout(resolve, wait.pollMs));
  }
}

/** Read the `rows` of a done source read; every row must have the four tree fields. */
function readRows(output: Record<string, unknown>): TrackTreeInput[] {
  const rows: unknown = output.rows;
  if (!Array.isArray(rows)) throw new Error("source read output has no rows array");
  return rows.map(readRow);
}

/** One row of a source read as tree input; a row with a missing or mistyped field throws. */
function readRow(row: unknown): TrackTreeInput {
  if (typeof row !== "object" || row === null) throw new Error("source read row is not an object");
  const { id, label, topic, area }: { id?: unknown; label?: unknown; topic?: unknown; area?: unknown } = row;
  if (typeof id !== "number") throw new Error("source read row id is not a number");
  if (typeof label !== "string") throw new Error("source read row label is not a string");
  if (typeof topic !== "string") throw new Error("source read row topic is not a string");
  if (typeof area !== "string") throw new Error("source read row area is not a string");
  return { id, label, topic, area };
}
