import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  type LocalModelSettings,
} from "../src/localModel";
import { fillModel, type ModelCache } from "../src/relayModel";

const NO_MODEL_BODY = JSON.stringify({
  messages: [{ role: "user", content: "hi" }],
});

const TIMEOUT_MS = 5000;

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
    const out = await fillModel(
      body,
      settingsWith(""),
      fetchFn,
      {},
      TIMEOUT_MS,
    );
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
      TIMEOUT_MS,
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
      TIMEOUT_MS,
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
      TIMEOUT_MS,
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
      TIMEOUT_MS,
    );
    expect(out).toBe(NO_MODEL_BODY);
    expect(cache.model).toBeUndefined();
    await fillModel(
      NO_MODEL_BODY,
      settingsWith(""),
      fetchFn,
      cache,
      TIMEOUT_MS,
    );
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
      TIMEOUT_MS,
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
      TIMEOUT_MS,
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
      TIMEOUT_MS,
    );
    expect(out).toBe(NO_MODEL_BODY);
    expect(cache.model).toBeUndefined();
  });

  it("gives up on a held tags request at the timeout passed in, not before", async () => {
    const timeoutMs = 40;
    const TIMER_SLACK_MS = 10;
    const held = (
      _input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        );
      });
    const started = performance.now();
    const out = await fillModel(
      NO_MODEL_BODY,
      settingsWith(""),
      held,
      {},
      timeoutMs,
    );
    expect(out).toBe(NO_MODEL_BODY);
    const elapsed = performance.now() - started;
    // AbortSignal.timeout and performance.now use separate clocks: allow their granularity.
    expect(elapsed).toBeGreaterThanOrEqual(timeoutMs - TIMER_SLACK_MS);
    expect(elapsed).toBeLessThan(timeoutMs + 1000);
  });

  it("does not reuse a model cached for another server", async () => {
    const cache: ModelCache = {};
    const hostA: LocalModelSettings = {
      ...settingsWith(""),
      host: "10.0.0.1",
    };
    const hostB: LocalModelSettings = {
      ...settingsWith(""),
      host: "10.0.0.2",
    };
    const fetchFn = (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      return Promise.resolve(
        tagsAnswer(url.includes("10.0.0.2") ? ["model-b"] : ["model-a"]),
      );
    };
    const outA = await fillModel(
      NO_MODEL_BODY,
      hostA,
      fetchFn,
      cache,
      TIMEOUT_MS,
    );
    const outB = await fillModel(
      NO_MODEL_BODY,
      hostB,
      fetchFn,
      cache,
      TIMEOUT_MS,
    );
    expect(JSON.parse(outA)).toMatchObject({ model: "model-a" });
    expect(JSON.parse(outB)).toMatchObject({ model: "model-b" });
  });

  it("returns a request text that is not a JSON object unchanged, with no fetch", async () => {
    const { fetchFn, urls } = fakeFetch(() => tagsAnswer(["server"]));
    const out = await fillModel(
      "not json {",
      settingsWith(""),
      fetchFn,
      {},
      TIMEOUT_MS,
    );
    expect(out).toBe("not json {");
    expect(urls).toEqual([]);
  });
});
