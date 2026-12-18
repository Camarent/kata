import { describe, expect, it, vi } from "vitest";
import type { CoreClient, JobStatus } from "../src/coreClient";
import { JobPollFailed, JobPollTimedOut, pollJob } from "../src/jobPoll";

function jobStatusOf(status: string): JobStatus {
  return { status, known: null, topic: null };
}

/** A fake client whose jobStatus answers the given statuses in order, then repeats the last one. */
function clientAnswering(statuses: string[]): Pick<CoreClient, "jobStatus"> & { jobStatus: ReturnType<typeof vi.fn> } {
  let poll = 0;
  return {
    jobStatus: vi.fn(async () => jobStatusOf(statuses[Math.min(poll++, statuses.length - 1)])),
  };
}

describe("pollJob", () => {
  it("returns the done status once the job reports done, after polling through running", async () => {
    const client = clientAnswering(["queued", "running", "done"]);
    const status = await pollJob(client, 7, 0, 60_000);
    expect(status).toEqual(jobStatusOf("done"));
    expect(client.jobStatus).toHaveBeenCalledTimes(3);
    expect(client.jobStatus).toHaveBeenCalledWith(7);
  });

  it("throws JobPollFailed carrying the failed status when the job reports failed", async () => {
    const client = clientAnswering(["running", "failed"]);
    const err = await pollJob(client, 7, 0, 60_000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobPollFailed);
    expect((err as JobPollFailed).message).toBe("job failed");
    expect((err as JobPollFailed).status).toEqual(jobStatusOf("failed"));
    expect(client.jobStatus).toHaveBeenCalledTimes(2);
  });

  it("throws JobPollTimedOut when the job still runs past maxWaitMs", async () => {
    const client = clientAnswering(["running"]);
    const err = await pollJob(client, 7, 0, 0).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JobPollTimedOut);
    expect((err as JobPollTimedOut).message).toBe("job timed out");
  });

  it("throws scan cancelled without a status check when the signal is already aborted", async () => {
    const client = clientAnswering(["running", "done"]);
    const controller = new AbortController();
    controller.abort();
    await expect(pollJob(client, 7, 0, 60_000, { signal: controller.signal })).rejects.toThrow("scan cancelled");
    expect(client.jobStatus).not.toHaveBeenCalled();
  });
});
