import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import { CoreHttpError } from "../src/coreClientErrors";
import { libraryApi } from "../src/coreClientLibrary";
import { handlePanelMessage } from "../src/backgroundPanel";
import type { Backend } from "../src/backgroundBackendTypes";
import { fakeCoreFetch, type CoreHandler } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

/** A client whose only route is PATCH /v1/lists/{list_id}, answered by `answer`. */
function renameClient(answer: CoreHandler<"PATCH /v1/lists/{list_id}">) {
  const fetchImpl = fakeCoreFetch({ "PATCH /v1/lists/{list_id}": answer });
  const client = new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
  return { client, fetchImpl };
}

describe("library renameList", () => {
  it("sends PATCH /v1/lists/{id} with the new name as the body", async () => {
    const { client, fetchImpl } = renameClient(() => ({ id: 42, item_count: 3, name: "Week 3" }));
    await libraryApi(client).renameList(42, "Week 3");
    expect(fetchImpl.calls.map((call) => call.method)).toEqual(["PATCH"]);
    expect(fetchImpl.calls.map((call) => call.url.pathname)).toEqual(["/v1/lists/42"]);
    expect(fetchImpl.calls.map((call) => call.body)).toEqual([{ name: "Week 3" }]);
  });

  it("returns the renamed list as the server sent it", async () => {
    const { client } = renameClient(() => ({ id: 42, item_count: 3, name: "Week 3" }));
    expect(await libraryApi(client).renameList(42, "Week 3")).toEqual({ id: 42, item_count: 3, name: "Week 3" });
  });

  it("rejects with CoreHttpError 409 when another list has the name", async () => {
    const { client } = renameClient(
      () =>
        new Response(JSON.stringify({ detail: "duplicate" }), {
          status: 409,
          headers: { "Content-Type": "application/json" },
        }),
    );
    const error = await libraryApi(client)
      .renameList(42, "Taken")
      .then(() => null, (err: unknown) => err);
    expect(error).toBeInstanceOf(CoreHttpError);
    expect((error as CoreHttpError).status).toBe(409);
  });
});

describe("panel renameList message", () => {
  it("passes the list id and the name to the backend", async () => {
    const calls: Array<[number, string]> = [];
    const backend = {
      renameNamedList(listId: number, name: string) {
        calls.push([listId, name]);
        return Promise.resolve({ id: listId, item_count: 0, name });
      },
    } as unknown as Backend;
    const reply = await handlePanelMessage(backend, { type: "panel:renameList", listId: 42, name: "Week 3" });
    expect(calls).toEqual([[42, "Week 3"]]);
    expect(reply).toEqual({ ok: true, data: { id: 42, item_count: 0, name: "Week 3" } });
  });

  it("replies with status 409 when the core refuses the duplicate name", async () => {
    const backend = {
      renameNamedList() {
        return Promise.reject(new CoreHttpError(409, "duplicate"));
      },
    } as unknown as Backend;
    const reply = await handlePanelMessage(backend, { type: "panel:renameList", listId: 42, name: "Taken" });
    expect(reply).toMatchObject({ ok: false, status: 409 });
  });
});
