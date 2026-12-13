import { describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import type { AllowedSource } from "../src/coreClientTypes";
import { listAllowedSources, removeAllowedSource, trustAllowedSource } from "../src/coreClientTracks";

const BASE = "http://127.0.0.1:8080";

interface Call {
  url: string;
  method: string;
}

/** Fake fetch that records method and URL and answers with `status` and `json`. */
function fakeFetch(status: number, json: unknown = {}) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET" });
    return new Response(status === 204 ? null : JSON.stringify(json), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

function clientWith(fetchImpl: typeof fetch): CoreClient {
  return new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
}

const ROWS: AllowedSource[] = [
  { id: 3, host: "en.wikipedia.org", tier: 1, status: "trusted" },
  { id: 7, host: "example.org", tier: 2, status: "pending" },
];

describe("allowed sources client", () => {
  it("listAllowedSources sends GET /quiz/sources and parses the rows", async () => {
    const { fn, calls } = fakeFetch(200, ROWS);
    const rows = await listAllowedSources(clientWith(fn));
    expect(calls).toEqual([{ url: `${BASE}/quiz/sources`, method: "GET" }]);
    expect(rows).toEqual(ROWS);
  });

  it("trustAllowedSource sends POST /quiz/sources/{id}/trust", async () => {
    const { fn, calls } = fakeFetch(204);
    await trustAllowedSource(clientWith(fn), 7);
    expect(calls).toEqual([{ url: `${BASE}/quiz/sources/7/trust`, method: "POST" }]);
  });

  it("removeAllowedSource sends POST /quiz/sources/{id}/revoke", async () => {
    const { fn, calls } = fakeFetch(204);
    await removeAllowedSource(clientWith(fn), 3);
    expect(calls).toEqual([{ url: `${BASE}/quiz/sources/3/revoke`, method: "POST" }]);
  });
});
