import { describe, expect, it, vi } from "vitest";
import type { CoreClient, JobStatus } from "../src/coreClient";
import type { ScanGraphInput } from "../src/coreClientGraph";
import {
  GRAPH_PART_CONCURRENCY,
  GRAPH_PART_MAX_BYTES,
  runGraphParts,
  splitGraphParts,
  startGraphRead,
} from "../src/scanGraphParts";

const utf8 = (text: string): number => new TextEncoder().encode(text).length;

function jobStatusOf(status: string, output?: Record<string, unknown>): JobStatus {
  return { status, known: null, topic: null, output: output ?? null };
}

function inputOf(partIndex: number, partTotal: number, text: string): ScanGraphInput {
  return { pageKey: "https://ex.test/p", url: "https://ex.test/p", title: "T", text, partIndex, partTotal };
}

const TIMING = { pollMs: 0, maxWaitMs: 1000 };

/** One macrotask: lets every queued promise settle without waiting on a timer's length. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("splitGraphParts", () => {
  it("keeps a short text as one part", () => {
    expect(splitGraphParts("one\n\ntwo")).toEqual(["one\n\ntwo"]);
  });

  it("splits at a blank line when the two paragraphs do not fit one part, and joins back to the text", () => {
    const text = `${"x".repeat(2000)}\n\n${"y".repeat(2000)}`;
    const parts = splitGraphParts(text);
    expect(parts).toHaveLength(2);
    expect(parts.join("")).toBe(text);
  });

  it("counts UTF-8 bytes, so two-byte text splits where its characters would not", () => {
    const text = `${"é".repeat(1000)}\n\n${"é".repeat(1000)}`;
    expect(text.length).toBeLessThan(GRAPH_PART_MAX_BYTES);
    expect(splitGraphParts(text)).toHaveLength(2);
  });

  it("gives a paragraph longer than the limit a part of its own", () => {
    const long = `${"z".repeat(3500)}\n\n`;
    const parts = splitGraphParts(`s\n\n${long}w`);
    expect(parts).toEqual(["s\n\n", long, "w"]);
    expect(utf8(long)).toBeGreaterThan(GRAPH_PART_MAX_BYTES);
  });
});

describe("runGraphParts", () => {
  it("queues each part as one job with its index and total, at most four in flight", async () => {
    const polls: Array<(status: JobStatus) => void> = [];
    let nextId = 10;
    const client = {
      scanGraph: vi.fn(async (_input: ScanGraphInput) => nextId++),
      jobStatus: vi.fn(() => new Promise<JobStatus>((resolve) => polls.push(resolve))),
      cancelJob: vi.fn(async (_id: number) => undefined),
    };
    const inputs = Array.from({ length: 6 }, (_, index) => inputOf(index, 6, `part ${index}`));
    const read = startGraphRead(client, () => true);
    const done = runGraphParts(client, inputs, read, TIMING);
    await settle();
    expect(client.scanGraph).toHaveBeenCalledTimes(GRAPH_PART_CONCURRENCY);
    expect(client.scanGraph.mock.calls[0]?.[0]).toEqual(inputs[0]);
    while (polls.length > 0) {
      polls.splice(0).forEach((resolve) => resolve(jobStatusOf("done", { bad_lines: 1 })));
      await settle();
    }
    const results = await done;
    expect(client.scanGraph).toHaveBeenCalledTimes(6);
    expect(results.map((result) => (result.kind === "done" ? result.badLines : -1))).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it("Stop cancels each open part job once, queues no further part and ends the read with no failed part", async () => {
    let nextId = 7;
    const client = {
      scanGraph: vi.fn(async (_input: ScanGraphInput) => nextId++),
      jobStatus: vi.fn(async () => jobStatusOf("running")),
      cancelJob: vi.fn(async (_id: number) => undefined),
    };
    const read = startGraphRead(client, () => true);
    const inputs = Array.from({ length: 6 }, (_, index) => inputOf(index, 6, `part ${index}`));
    const done = runGraphParts(client, inputs, read, TIMING);
    await settle();
    expect(client.scanGraph).toHaveBeenCalledTimes(GRAPH_PART_CONCURRENCY);
    read.stop();
    const results = await done;
    expect(client.cancelJob.mock.calls.map((call) => call[0])).toEqual([7, 8, 9, 10]);
    expect(results.every((result) => result.kind === "cancelled")).toBe(true);
    expect(client.scanGraph).toHaveBeenCalledTimes(GRAPH_PART_CONCURRENCY);
  });

  it("Stop cancels the match jobs of parts that finished before it, once each", async () => {
    const client = {
      scanGraph: vi.fn(async (_input: ScanGraphInput) => 1),
      jobStatus: vi.fn(async () => jobStatusOf("done", { bad_lines: 0, match_job_ids: [50, 51] })),
      cancelJob: vi.fn(async (_id: number) => undefined),
    };
    const read = startGraphRead(client, () => true);
    await runGraphParts(client, [inputOf(0, 1, "a")], read, TIMING);
    expect(client.cancelJob).not.toHaveBeenCalled();
    read.stop();
    expect(client.cancelJob.mock.calls.map((call) => call[0])).toEqual([50, 51]);
  });

  it("a part failing with a fatal code queues no further part and cancels the open part jobs", async () => {
    let nextId = 20;
    const cancelled = new Set<number>();
    const client = {
      scanGraph: vi.fn(async (_input: ScanGraphInput) => nextId++),
      // Job 20 fails with no_credit; the others run until Stop or a halt cancels them, and a cancelled one reports failed.
      jobStatus: vi.fn(async (jobId: number) => {
        if (jobId === 20) return jobStatusOf("failed", { error: "no_credit", detail: [] });
        return cancelled.has(jobId) ? jobStatusOf("failed") : jobStatusOf("running");
      }),
      cancelJob: vi.fn(async (id: number) => {
        cancelled.add(id);
      }),
    };
    const read = startGraphRead(client, () => true);
    const inputs = Array.from({ length: 6 }, (_, index) => inputOf(index, 6, `part ${index}`));
    const done = runGraphParts(client, inputs, read, TIMING);
    await settle();
    // The first part failed fatally and cancelled the three others still open; no further part was queued.
    const results = await done;
    expect(client.scanGraph).toHaveBeenCalledTimes(GRAPH_PART_CONCURRENCY);
    expect(client.cancelJob.mock.calls.map((call) => call[0])).toEqual([21, 22, 23]);
    expect(read.stopped()).toBe(false);
    expect(results.map((result) => result.kind)).toEqual(["failed", "failed", "failed", "failed", "failed", "failed"]);
  });

  it("a fatal halt cancels the match jobs of parts that finished before it, once each", async () => {
    let nextId = 20;
    const client = {
      scanGraph: vi.fn(async (_input: ScanGraphInput) => nextId++),
      // Job 20 finishes with a match job; job 21 fails with no_credit; the rest run until a cancel.
      jobStatus: vi.fn(async (jobId: number) => {
        if (jobId === 20) return jobStatusOf("done", { bad_lines: 0, match_job_ids: [50] });
        if (jobId === 21) return jobStatusOf("failed", { error: "no_credit", detail: [] });
        return jobStatusOf("running");
      }),
      cancelJob: vi.fn(async (_id: number) => undefined),
    };
    const read = startGraphRead(client, () => true);
    const inputs = Array.from({ length: 6 }, (_, index) => inputOf(index, 6, `part ${index}`));
    const results = await runGraphParts(client, inputs, read, TIMING);
    expect(read.halted()).toBe(true);
    expect(results.some((result) => result.kind === "done")).toBe(true);
    const matchCancels = client.cancelJob.mock.calls.filter((call) => call[0] === 50);
    expect(matchCancels).toHaveLength(1);
  });

  it("a failed part keeps the code and detail its job stored", async () => {
    const detail = [{ provider: "ollama", outcome: "timeout" }];
    const client = {
      scanGraph: vi.fn(async (_input: ScanGraphInput) => 30),
      jobStatus: vi.fn(async () => jobStatusOf("failed", { error: "relay_timeout", detail })),
      cancelJob: vi.fn(async (_id: number) => undefined),
    };
    const read = startGraphRead(client, () => true);
    const results = await runGraphParts(client, [inputOf(0, 1, "a")], read, TIMING);
    const [only] = results;
    expect(only?.kind === "failed" ? only.failure.code : undefined).toBe("relay_timeout");
    expect(only?.kind === "failed" ? only.failure.detail?.map((item) => item.provider) : undefined).toEqual(["ollama"]);
    expect(read.halted()).toBe(false);
  });
});
