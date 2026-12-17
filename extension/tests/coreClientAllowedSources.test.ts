import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import type { Routes } from "../src/generated/coreApi";
import { listAllowedSources, removeAllowedSource, trustAllowedSource } from "../src/coreClientTracks";
import { fakeCoreFetch } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

type AllowedSourceOut = Routes["GET /quiz/sources"]["response"][number];

function clientWith(fetchImpl: typeof fetch): CoreClient {
  return new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
}

const ROWS: AllowedSourceOut[] = [
  { id: 3, host: "en.wikipedia.org", tier: 1, status: "trusted" },
  { id: 7, host: "example.org", tier: 2, status: "pending" },
];

describe("allowed sources client", () => {
  it("listAllowedSources sends GET /quiz/sources and parses the rows", async () => {
    const fn = fakeCoreFetch({ "GET /quiz/sources": () => ROWS });
    const rows = await listAllowedSources(clientWith(fn));
    expect(fn.calls).toHaveLength(1);
    expect(fn.calls[0].method).toBe("GET");
    expect(fn.calls[0].url.href).toBe(`${BASE}/quiz/sources`);
    expect(rows).toEqual(ROWS);
  });

  it("trustAllowedSource sends POST /quiz/sources/{id}/trust", async () => {
    const fn = fakeCoreFetch({ "POST /quiz/sources/{source_id}/trust": () => undefined });
    await trustAllowedSource(clientWith(fn), 7);
    expect(fn.calls).toHaveLength(1);
    expect(fn.calls[0].method).toBe("POST");
    expect(fn.calls[0].url.href).toBe(`${BASE}/quiz/sources/7/trust`);
  });

  it("removeAllowedSource sends POST /quiz/sources/{id}/revoke", async () => {
    const fn = fakeCoreFetch({ "POST /quiz/sources/{source_id}/revoke": () => undefined });
    await removeAllowedSource(clientWith(fn), 3);
    expect(fn.calls).toHaveLength(1);
    expect(fn.calls[0].method).toBe("POST");
    expect(fn.calls[0].url.href).toBe(`${BASE}/quiz/sources/3/revoke`);
  });
});
