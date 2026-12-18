import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import { CoreHttpError } from "../src/coreClientErrors";
import { readTrackSource, startSourceRead } from "../src/coreClientSourceRead";
import type { Routes } from "../src/generated/coreApi";
import { coreReply } from "./helpers/coreMocks";

type JobStatusAnswer = Routes["GET /jobs/{job_id}"]["response"];

const BASE = "http://127.0.0.1:8080";
const JOB_ID = 9;
const ROW = { id: 7, label: "Loops", topic: "Control", area: "Programming" };

/**
 * Fake fetch: the POST answers with a queued job id; each GET of the job answers with the next
 * status in `statuses` (the last one repeats). Records the URLs and POST bodies it saw.
 */
function routedFetch(statuses: JobStatusAnswer[]) {
  const urls: string[] = [];
  const bodies: unknown[] = [];
  let polls = 0;
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (init?.method === "POST") {
      bodies.push(init.body === undefined ? undefined : JSON.parse(String(init.body)));
      return coreReply("POST /v1/tracks/{track_id}/source-reads", { job_id: JOB_ID }, { status: 202 });
    }
    const status = statuses[Math.min(polls, statuses.length - 1)];
    polls += 1;
    return coreReply("GET /jobs/{job_id}", status);
  });
  return { fn: fn as unknown as typeof fetch, urls, bodies };
}

function clientWith(fetchImpl: typeof fetch): CoreClient {
  return new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
}

const DONE = { status: "done", topic: null, known: null, output: { rows: [ROW], dropped: 0 } };
const FAST = { pollMs: 10, maxWaitMs: 50 };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("startSourceRead", () => {
  it("queues the read with the body and returns the job id", async () => {
    const fake = routedFetch([]);
    const id = await startSourceRead(clientWith(fake.fn), 4, "page text");
    expect(id).toBe(JOB_ID);
    expect(fake.urls).toEqual([`${BASE}/v1/tracks/4/source-reads`]);
    expect(fake.bodies).toEqual([{ body: "page text" }]);
  });

  it("encodes a hostile track id in the path", async () => {
    const fake = routedFetch([]);
    // @ts-expect-error a JavaScript caller can pass any value; the path must still be encoded
    await startSourceRead(clientWith(fake.fn), "1/../../x", "text");
    expect(fake.urls).toEqual([`${BASE}/v1/tracks/1%2F..%2F..%2Fx/source-reads`]);
  });
});

describe("readTrackSource", () => {
  it("returns the rows of a done job as tree input", async () => {
    const fake = routedFetch([DONE]);
    const rows = await readTrackSource(clientWith(fake.fn), 4, "page text", FAST);
    expect(rows).toEqual([ROW]);
  });

  it("throws CoreHttpError 502 with the stored reason code when the job failed", async () => {
    const fake = routedFetch([{ status: "failed", topic: null, known: null, output: { error: "parse_error" } }]);
    const err = await readTrackSource(clientWith(fake.fn), 4, "page text", FAST).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect(err).toMatchObject({ status: 502, code: "parse_error" });
  });

  it("throws when a row has a mistyped field", async () => {
    const fake = routedFetch([
      { status: "done", topic: null, known: null, output: { rows: [{ ...ROW, label: 42 }], dropped: 0 } },
    ]);
    await expect(readTrackSource(clientWith(fake.fn), 4, "page text", FAST)).rejects.toThrow(/label/);
  });

  it("throws when the done output has no rows array", async () => {
    const fake = routedFetch([{ status: "done", topic: null, known: null, output: { dropped: 0 } }]);
    await expect(readTrackSource(clientWith(fake.fn), 4, "page text", FAST)).rejects.toThrow(/rows/);
  });

  it("throws CoreHttpError 504 relay_timeout when the job runs past the wait limit", async () => {
    vi.useFakeTimers();
    const fake = routedFetch([{ status: "running", topic: null, known: null, output: null }]);
    const result = readTrackSource(clientWith(fake.fn), 4, "page text", FAST).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(200);
    expect(await result).toMatchObject({ status: 504, code: "relay_timeout" });
  });
});
