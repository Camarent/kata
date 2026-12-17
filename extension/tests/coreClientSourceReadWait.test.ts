import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_WAIT_MS, POLL_MS, SOURCE_READ_MAX_WAIT_MS } from "../src/config";
import { CoreClient } from "../src/coreClient";
import { CoreHttpError } from "../src/coreClientErrors";
import { readTrackSource } from "../src/coreClientSourceRead";

const BASE = "http://127.0.0.1:8080";
const JOB_ID = 9;
const ROW = { id: 7, label: "Loops", topic: "Control", area: "Programming" };

/**
 * Fake fetch on the fake clock: the POST answers with a job id; a GET of the job answers `running`
 * until `doneAfterMs` have passed since the POST, then `done` with one row. `null` never finishes.
 */
function clockFetch(doneAfterMs: number | null) {
  let startedAt = 0;
  const fn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const headers = { "Content-Type": "application/json" };
    if (init?.method === "POST") {
      startedAt = Date.now();
      return new Response(JSON.stringify({ job_id: JOB_ID }), {
        status: 202,
        headers,
      });
    }
    const finished =
      doneAfterMs !== null && Date.now() - startedAt >= doneAfterMs;
    const status = finished
      ? {
          status: "done",
          topic: null,
          known: null,
          output: { rows: [ROW], dropped: 0 },
        }
      : { status: "running", topic: null, known: null, output: null };
    return new Response(JSON.stringify(status), { status: 200, headers });
  });
  return fn as unknown as typeof fetch;
}

function clientWith(fetchImpl: typeof fetch): CoreClient {
  return new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("readTrackSource default wait limit", () => {
  it("returns the rows of a job that finishes after MAX_WAIT_MS", async () => {
    const doneAfterMs = MAX_WAIT_MS + 5 * POLL_MS;
    const result = readTrackSource(
      clientWith(clockFetch(doneAfterMs)),
      4,
      "page text",
    );
    await vi.advanceTimersByTimeAsync(doneAfterMs + 2 * POLL_MS);
    await expect(result).resolves.toEqual([ROW]);
  });

  it("rejects with relay_timeout only once SOURCE_READ_MAX_WAIT_MS has passed", async () => {
    const result = readTrackSource(
      clientWith(clockFetch(null)),
      4,
      "page text",
    ).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(MAX_WAIT_MS + 2 * POLL_MS);
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(SOURCE_READ_MAX_WAIT_MS);
    const err = await result;
    expect(err).toBeInstanceOf(CoreHttpError);
    expect(err).toMatchObject({ status: 504, code: "relay_timeout" });
  });
});
