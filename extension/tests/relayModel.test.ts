import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  type LocalModelSettings,
} from "../src/localModel";
import { fillModel, type ModelCache } from "../src/relayModel";

const NO_MODEL_BODY = JSON.stringify({
  messages: [{ role: "user", content: "hi" }],
});

function settingsWith(modelName: string): LocalModelSettings {
  return { ...DEFAULT_LOCAL_MODEL_SETTINGS, modelName };
}

/** A fake fetch that records each requested URL and answers with the given response. */
function fakeFetch(answer: () => Response): {
  fetchFn: typeof fetch;
  urls: string[];
} {
  const urls: string[] = [];
  const fetchFn = (input: RequestInfo | URL): Promise<Response> => {
    urls.push(String(input));
    return Promise.resolve(answer());
  };
  return { fetchFn, urls };
}

function tagsAnswer(names: string[]): Response {
  return Response.json({ models: names.map((name) => ({ name })) });
}

describe("fillModel", () => {
  it("returns a body that already names a model unchanged, with no fetch", async () => {
    const body = JSON.stringify({ model: "given", messages: [] });
    const { fetchFn, urls } = fakeFetch(() => tagsAnswer(["server"]));
    const out = await fillModel(body, settingsWith(""), fetchFn, {});
    expect(out).toBe(body);
    expect(urls).toEqual([]);
  });

  it("uses the saved model name over the server list, with no fetch", async () => {
    const { fetchFn, urls } = fakeFetch(() => tagsAnswer(["server-model"]));
    const out = await fillModel(
      NO_MODEL_BODY,
      settingsWith("saved-model"),
      fetchFn,
      {},
    );
    expect(JSON.parse(out)).toMatchObject({ model: "saved-model" });
    expect(urls).toEqual([]);
  });

  it("reads the server list once with an empty saved name, takes the first model and caches it", async () => {
    const cache: ModelCache = {};
    const { fetchFn, urls } = fakeFetch(() => tagsAnswer(["first", "second"]));
    const first = await fillModel(
      NO_MODEL_BODY,
      settingsWith(""),
      fetchFn,
      cache,
    );
    expect(JSON.parse(first)).toMatchObject({ model: "first" });
    expect(urls).toEqual([
      `http://127.0.0.1:${DEFAULT_LOCAL_MODEL_SETTINGS.port}/api/tags`,
    ]);
    const second = await fillModel(
      NO_MODEL_BODY,
      settingsWith(""),
      fetchFn,
      cache,
    );
    expect(JSON.parse(second)).toMatchObject({ model: "first" });
    expect(urls).toHaveLength(1);
  });

  it("returns the request unchanged and caches nothing when the tags answer is not JSON", async () => {
    const cache: ModelCache = {};
    const { fetchFn, urls } = fakeFetch(
      () => new Response("<html>", { status: 200 }),
    );
    const out = await fillModel(
      NO_MODEL_BODY,
      settingsWith(""),
      fetchFn,
      cache,
    );
    expect(out).toBe(NO_MODEL_BODY);
    expect(cache.model).toBeUndefined();
    await fillModel(NO_MODEL_BODY, settingsWith(""), fetchFn, cache);
    expect(urls).toHaveLength(2);
  });

  it("returns the request unchanged and caches nothing when the server list is empty", async () => {
    const cache: ModelCache = {};
    const { fetchFn } = fakeFetch(() => tagsAnswer([]));
    const out = await fillModel(
      NO_MODEL_BODY,
      settingsWith(""),
      fetchFn,
      cache,
    );
    expect(out).toBe(NO_MODEL_BODY);
    expect(cache.model).toBeUndefined();
  });

  it("returns the request unchanged when the tags request answers with an error status", async () => {
    const cache: ModelCache = {};
    const { fetchFn } = fakeFetch(() =>
      Response.json({ models: [{ name: "x" }] }, { status: 500 }),
    );
    const out = await fillModel(
      NO_MODEL_BODY,
      settingsWith(""),
      fetchFn,
      cache,
    );
    expect(out).toBe(NO_MODEL_BODY);
    expect(cache.model).toBeUndefined();
  });

  it("returns the request unchanged and caches nothing when the fetch fails", async () => {
    const cache: ModelCache = {};
    const fetchFn = (): Promise<Response> =>
      Promise.reject(new TypeError("fetch failed"));
    const out = await fillModel(
      NO_MODEL_BODY,
      settingsWith(""),
      fetchFn,
      cache,
    );
    expect(out).toBe(NO_MODEL_BODY);
    expect(cache.model).toBeUndefined();
  });

  it("returns a request text that is not a JSON object unchanged, with no fetch", async () => {
    const { fetchFn, urls } = fakeFetch(() => tagsAnswer(["server"]));
    const out = await fillModel("not json {", settingsWith(""), fetchFn, {});
    expect(out).toBe("not json {");
    expect(urls).toEqual([]);
  });
});
