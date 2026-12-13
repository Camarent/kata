import { describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import { CoreHttpError } from "../src/coreClientErrors";
import { libraryApi } from "../src/coreClientLibrary";

const BASE = "http://127.0.0.1:8080";

/** Fake client that records each request URL and answers with the given status and JSON body. */
function fakeClient(status: number, body: string): { client: CoreClient; urls: string[] } {
  const urls: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(body, { status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  const client = new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
  return { client, urls };
}

describe("library listListItems", () => {
  it("requests GET /v1/lists/{id}/items for the given list", async () => {
    const { client, urls } = fakeClient(200, JSON.stringify({ items: [] }));
    await libraryApi(client).listListItems(42);
    expect(urls).toEqual([`${BASE}/v1/lists/42/items`]);
  });

  it("returns the items of the reply in label order as the server sent them", async () => {
    const items = [
      { concept_id: 2, label: "Alpha", topic_label: "Topic A" },
      { concept_id: 1, label: "Beta", topic_label: "Topic B" },
    ];
    const { client } = fakeClient(200, JSON.stringify({ items }));
    expect(await libraryApi(client).listListItems(7)).toEqual(items);
  });

  it("rejects with CoreHttpError 404 when the list is not owned", async () => {
    const { client } = fakeClient(404, JSON.stringify({ detail: "not found" }));
    const error = await libraryApi(client)
      .listListItems(9)
      .then(() => null, (err: unknown) => err);
    expect(error).toBeInstanceOf(CoreHttpError);
    expect((error as CoreHttpError).status).toBe(404);
  });
});
