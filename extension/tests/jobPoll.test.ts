import { describe, expect, it, vi } from "vitest";
import type { CoreClient, JobStatus } from "../src/coreClient";
import { pollJob } from "../src/jobPoll";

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
  it("resolves once the job reports done, after polling through running", async () => {
    const client = clientAnswering(["queued", "running", "done"]);
    await pollJob(client, 7, 0, 60_000);
    expect(client.jobStatus).toHaveBeenCalledTimes(3);
    expect(client.jobStatus).toHaveBeenCalledWith(7);
  });

  it("throws job failed when the job reports failed", async () => {
    const client = clientAnswering(["running", "failed"]);
    await expect(pollJob(client, 7, 0, 60_000)).rejects.toThrow("job failed");
    expect(client.jobStatus).toHaveBeenCalledTimes(2);
  });

  it("throws job timed out when the job still runs past maxWaitMs", async () => {
    const client = clientAnswering(["running"]);
    await expect(pollJob(client, 7, 0, 0)).rejects.toThrow("job timed out");
  });
});
