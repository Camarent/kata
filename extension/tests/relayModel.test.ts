import { describe, expect, it } from "vitest";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";
import { resolveLocalModel, type ModelCache } from "../src/relayModel";

const TIMEOUT_MS = 5000;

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

/** The GET /v1/models answer for the given model ids. */
function listAnswer(ids: string[]): Response {
  return Response.json({ object: "list", data: ids.map((id) => ({ id })) });
}

describe("resolveLocalModel", () => {
  it("uses the chosen level when the server lists it, with no fallback", async () => {
    const { fetchFn, urls } = fakeFetch(() => listAnswer(["other", "kata-l"]));
    const out = await resolveLocalModel("kata-l", DEFAULT_LOCAL_MODEL_SETTINGS, fetchFn, {}, TIMEOUT_MS);
    expect(out).toEqual({ name: "kata-l", fallback: null });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/\/v1\/models$/);
  });

  it("matches the chosen level with the :latest rule", async () => {
    const { fetchFn } = fakeFetch(() => listAnswer(["kata-l:latest"]));
    const out = await resolveLocalModel("kata-l", DEFAULT_LOCAL_MODEL_SETTINGS, fetchFn, {}, TIMEOUT_MS);
    expect(out).toEqual({ name: "kata-l:latest", fallback: null });
  });

  it("uses the first listed id and saves the fallback when the chosen level is missing", async () => {
    const { fetchFn } = fakeFetch(() => listAnswer(["llama3", "phi"]));
    const out = await resolveLocalModel("kata-l", DEFAULT_LOCAL_MODEL_SETTINGS, fetchFn, {}, TIMEOUT_MS);
    expect(out).toEqual({ name: "llama3", fallback: { chosen: "kata-l", used: "llama3" } });
  });

  it("gives the same model on the second call, reading the list once", async () => {
    const { fetchFn, urls } = fakeFetch(() => listAnswer(["llama3", "phi"]));
    const cache: ModelCache = {};
    const first = await resolveLocalModel("kata-l", DEFAULT_LOCAL_MODEL_SETTINGS, fetchFn, cache, TIMEOUT_MS);
    const second = await resolveLocalModel("kata-l", DEFAULT_LOCAL_MODEL_SETTINGS, fetchFn, cache, TIMEOUT_MS);
    expect(second).toEqual(first);
    expect(urls).toHaveLength(1);
  });

  it("gives null when the server lists no model", async () => {
    const { fetchFn } = fakeFetch(() => listAnswer([]));
    const out = await resolveLocalModel("kata-l", DEFAULT_LOCAL_MODEL_SETTINGS, fetchFn, {}, TIMEOUT_MS);
    expect(out).toBeNull();
  });

  it("gives null when the server answers with an error", async () => {
    const { fetchFn } = fakeFetch(() => new Response("error", { status: 503 }));
    const out = await resolveLocalModel("kata-l", DEFAULT_LOCAL_MODEL_SETTINGS, fetchFn, {}, TIMEOUT_MS);
    expect(out).toBeNull();
  });
});
