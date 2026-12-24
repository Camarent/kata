import { describe, expect, it, vi } from "vitest";
import { CoreClient, CoreHttpError } from "../src/coreClient";
import { coreReply, fakeCoreFetch } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

function fakeAuth(token: string) {
  return {
    accessToken: vi.fn(async () => token),
    refresh: vi.fn(async () => token),
  };
}

describe("graph read methods", () => {
  it("graphTopics GETs /v1/graph/topics and returns the tree", async () => {
    const fetchImpl = fakeCoreFetch({
      "GET /v1/graph/topics": () => coreReply("GET /v1/graph/topics", []),
    });
    const client = new CoreClient({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });
    expect(await client.graphTopics()).toEqual([]);
    expect(fetchImpl.calls[0].method).toBe("GET");
    expect(fetchImpl.calls[0].url.pathname).toBe("/v1/graph/topics");
  });

  it("graphPage GETs /v1/graph/pages with the page_key URL-encoded", async () => {
    const pageKey = "https://ex.test/p?a=1&b=2";
    const fetchImpl = fakeCoreFetch({
      "GET /v1/graph/pages": () =>
        coreReply("GET /v1/graph/pages", {
          concepts: [],
          contexts: [],
        } as never),
    });
    const client = new CoreClient({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });
    await client.graphPage(pageKey);
    expect(fetchImpl.calls[0].url.pathname).toBe("/v1/graph/pages");
    expect(fetchImpl.calls[0].url.searchParams.get("page_key")).toBe(pageKey);
    expect(fetchImpl.calls[0].url.search).toContain(
      "page_key=https%3A%2F%2Fex.test%2Fp%3Fa%3D1%26b%3D2",
    );
  });

  it("graphConcept GETs /v1/graph/concepts/{id}", async () => {
    const fetchImpl = fakeCoreFetch({
      "GET /v1/graph/concepts/{concept_id}": () =>
        coreReply("GET /v1/graph/concepts/{concept_id}", {
          id: 5,
          contexts: [],
          edges: [],
        } as never),
    });
    const client = new CoreClient({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });
    await client.graphConcept(5);
    expect(fetchImpl.calls[0].method).toBe("GET");
    expect(fetchImpl.calls[0].url.pathname).toBe("/v1/graph/concepts/5");
  });

  it("sends the bearer token on graph reads", async () => {
    const fetchImpl = fakeCoreFetch({
      "GET /v1/graph/topics": () => coreReply("GET /v1/graph/topics", []),
    });
    const client = new CoreClient({
      baseUrl: BASE,
      auth: fakeAuth("tok-g"),
      timeoutMs: 1000,
      fetchImpl,
    });
    await client.graphTopics();
    expect(fetchImpl.calls[0].headers.get("Authorization")).toBe(
      "Bearer tok-g",
    );
  });

  it("graphConcept rejects with CoreHttpError on a 404", async () => {
    const fetchImpl = fakeCoreFetch({
      "GET /v1/graph/concepts/{concept_id}": () =>
        new Response(null, { status: 404 }),
    });
    const client = new CoreClient({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });
    await expect(client.graphConcept(99)).rejects.toBeInstanceOf(CoreHttpError);
  });
});

describe("scanGraph", () => {
  it("posts kind scan.graph with page_key, url, title and text, and returns the job id", async () => {
    const fetchImpl = fakeCoreFetch({
      "POST /jobs": () => coreReply("POST /jobs", { id: 21 }),
    });
    const client = new CoreClient({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });
    const id = await client.scanGraph({
      pageKey: "https://ex.test/p",
      url: "https://ex.test/p#top",
      title: "Page",
      text: "Body text",
      partIndex: 1,
      partTotal: 3,
    });
    expect(id).toBe(21);
    expect(fetchImpl.calls[0].method).toBe("POST");
    const body = fetchImpl.calls[0].body as { kind: string; payload: string };
    expect(body.kind).toBe("scan.graph");
    expect(JSON.parse(body.payload)).toEqual({
      page_key: "https://ex.test/p",
      url: "https://ex.test/p#top",
      title: "Page",
      text: "Body text",
      part_index: 1,
      part_total: 3,
    });
  });
});
