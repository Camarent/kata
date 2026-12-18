import type { CoreClient } from "./coreClient";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Polls one core job until it is done. Resolves when the job reports done; throws "job failed" when it
 * reports failed, and "job timed out" once `maxWaitMs` has passed while it still runs. Checks the status
 * before the first wait, and waits `pollMs` between checks.
 */
export async function pollJob(
  client: Pick<CoreClient, "jobStatus">,
  jobId: number,
  pollMs: number,
  maxWaitMs: number,
): Promise<void> {
  const started = Date.now();
  for (;;) {
    const status = await client.jobStatus(jobId);
    if (status.status === "done") return;
    if (status.status === "failed") throw new Error("job failed");
    if (Date.now() - started >= maxWaitMs) throw new Error("job timed out");
    await sleep(pollMs);
  }
}
