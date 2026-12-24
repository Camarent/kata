import { SCAN_CANCELLED } from "./backgroundPanel";
import type { CoreClient, JobStatus } from "./coreClient";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Thrown by `pollJob` when the job reports failed; `status` is the failed status, with its stored output. */
export class JobPollFailed extends Error {
  readonly status: JobStatus;

  constructor(status: JobStatus) {
    super("job failed");
    this.name = "JobPollFailed";
    this.status = status;
  }
}

/** Thrown by `pollJob` once `maxWaitMs` has passed while the job still runs. */
export class JobPollTimedOut extends Error {
  constructor() {
    super("job timed out");
    this.name = "JobPollTimedOut";
  }
}

/**
 * Polls one core job until it is done. Resolves with the done status, so the caller reads its output or
 * topic. Throws `JobPollFailed` when the job reports failed, and `JobPollTimedOut` once `maxWaitMs` has
 * passed while it still runs. Checks the status before the first wait, and waits `pollMs` between checks.
 * Throws `Error(SCAN_CANCELLED)` before a status check when `signal` is aborted.
 */
export async function pollJob(
  client: Pick<CoreClient, "jobStatus">,
  jobId: number,
  pollMs: number,
  maxWaitMs: number,
  opts: { signal?: AbortSignal } = {},
): Promise<JobStatus> {
  const started = Date.now();
  for (;;) {
    if (opts.signal?.aborted) throw new Error(SCAN_CANCELLED);
    const status = await client.jobStatus(jobId);
    if (status.status === "done") return status;
    if (status.status === "failed") throw new JobPollFailed(status);
    if (Date.now() - started >= maxWaitMs) throw new JobPollTimedOut();
    await sleep(pollMs);
  }
}
