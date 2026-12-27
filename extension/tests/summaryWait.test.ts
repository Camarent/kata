import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLibraryBackend } from "../src/backgroundBackendLibrary";
import { CoreClient } from "../src/coreClient";
import type { Session } from "../src/types";
import { fakeCoreFetch, type CoreHandlers } from "./helpers/coreMocks";

const SESSION: Session = { baseUrl: "http://127.0.0.1:8080" };

/** A JSON answer with the given HTTP status. */
function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Builds the library backend over a real CoreClient whose fetch is the fake core. */
function backendWith(handlers: CoreHandlers) {
  const fetchImpl = fakeCoreFetch(handlers);
  const client = new CoreClient({
    baseUrl: SESSION.baseUrl,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
  const backend = createLibraryBackend({
    requireSession: async () => SESSION,
    clientFor: () => client,
  });
  return { backend, fetchImpl };
}

/** Counts the calls the fake core received on one method and path. */
function countCalls(calls: { method: string; url: URL }[], method: string, path: string): number {
  return calls.filter((call) => call.method === method && call.url.pathname === path).length;
}

describe("requestSummary waits for a queued summary job", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the stored summary once the queued job is done", async () => {
    let summaryCalls = 0;
    let jobPolls = 0;
    const { backend } = backendWith({
      "POST /summary": () => {
        summaryCalls += 1;
        return summaryCalls === 1 ? json(202, { id: 5 }) : json(200, { status: "done", summary: "short" });
      },
      "GET /jobs/{job_id}": () => {
        jobPolls += 1;
        return jobPolls === 1
          ? { known: true, status: "running", topic: null }
          : { known: true, status: "done", output: {}, topic: null };
      },
    });
    const answer = backend.requestSummary("https://p", "page");
    await vi.runAllTimersAsync();
    expect(await answer).toEqual({ status: "done", summary: "short" });
    expect(summaryCalls).toBe(2);
  });

  it("returns the failed job's stored code and detail", async () => {
    const { backend } = backendWith({
      "POST /summary": () => json(202, { id: 6 }),
      "GET /jobs/{job_id}": () => ({
        known: true,
        status: "failed",
        output: { error: "relay_offline", detail: [{ provider: "ollama", outcome: "timeout" }] },
        topic: null,
      }),
    });
    const answer = backend.requestSummary("https://p", "page");
    await vi.runAllTimersAsync();
    expect(await answer).toEqual({
      failed: true,
      reason: "relay_offline",
      detail: [{ provider: "ollama", outcome: "timeout" }],
    });
  });

  it("returns relay_timeout when the job still runs at the wait limit", async () => {
    const { backend } = backendWith({
      "POST /summary": () => json(202, { id: 7 }),
      "GET /jobs/{job_id}": () => ({ known: true, status: "running", topic: null }),
    });
    const answer = backend.requestSummary("https://p", "page");
    await vi.runAllTimersAsync();
    expect(await answer).toEqual({ failed: true, reason: "relay_timeout", detail: [] });
  });

  it("returns too_large when POST /summary answers 413", async () => {
    const { backend } = backendWith({
      "POST /summary": () => json(413, { detail: { code: "too_large" } }),
    });
    expect(await backend.requestSummary("https://p", "page")).toEqual({
      failed: true,
      reason: "too_large",
      detail: [],
    });
  });

  it("returns a failure, with no second wait, when the second answer is queued again", async () => {
    const { backend, fetchImpl } = backendWith({
      "POST /summary": () => json(202, { id: 8 }),
      "GET /jobs/{job_id}": () => ({ known: true, status: "done", output: {}, topic: null }),
    });
    const answer = backend.requestSummary("https://p", "page");
    await vi.runAllTimersAsync();
    expect(await answer).toEqual({ failed: true, reason: "relay_timeout", detail: [] });
    expect(countCalls(fetchImpl.calls, "POST", "/summary")).toBe(2);
    expect(countCalls(fetchImpl.calls, "GET", "/jobs/8")).toBe(1);
  });
});
