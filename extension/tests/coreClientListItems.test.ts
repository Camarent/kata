import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import { CoreHttpError } from "../src/coreClientErrors";
import { libraryApi } from "../src/coreClientLibrary";
import { fakeCoreFetch, type CoreHandler } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

/** A client whose only route is GET /v1/lists/{list_id}/items, answered by `answer`. */
function listItemsClient(answer: CoreHandler<"GET /v1/lists/{list_id}/items">) {
  const fetchImpl = fakeCoreFetch({ "GET /v1/lists/{list_id}/items": answer });
  const client = new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
  return { client, fetchImpl };
}

describe("library listListItems", () => {
  it("requests GET /v1/lists/{id}/items for the given list", async () => {
    const { client, fetchImpl } = listItemsClient(() => ({ items: [] }));
    await libraryApi(client).listListItems(42);
    expect(fetchImpl.calls.map((call) => call.url.href)).toEqual([`${BASE}/v1/lists/42/items`]);
  });

  it("returns the items of the reply in label order as the server sent them", async () => {
    const items = [
      { concept_id: 2, label: "Alpha", topic_label: "Topic A" },
      { concept_id: 1, label: "Beta", topic_label: "Topic B" },
    ];
    const { client } = listItemsClient(() => ({ items }));
    expect(await libraryApi(client).listListItems(7)).toEqual(items);
  });

  it("rejects with CoreHttpError 404 when the list is not owned", async () => {
    const { client } = listItemsClient(
      () => new Response(JSON.stringify({ detail: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } }),
    );
    const error = await libraryApi(client)
      .listListItems(9)
      .then(() => null, (err: unknown) => err);
    expect(error).toBeInstanceOf(CoreHttpError);
    expect((error as CoreHttpError).status).toBe(404);
  });
});
