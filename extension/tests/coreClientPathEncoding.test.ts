import { describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import { jobStatus, setKnown } from "../src/coreClientMarks";
import { regenerateCourse } from "../src/coreClientCourses";
import { addGoalSource, getTrack } from "../src/coreClientTracks";
import { getSession } from "../src/coreClientExamMode";
import { libraryApi } from "../src/coreClientLibrary";

const BASE = "http://127.0.0.1:8080";

/** An id holding a path separator, a query start and a fragment start: it must stay one path segment. */
const HOSTILE = "a/b?c#d";
const ENCODED = "a%2Fb%3Fc%23d";

/** Fake fetch that records the request URL and answers 200 with an empty JSON object. */
function recordingClient(): { client: CoreClient; urls: string[] } {
  const urls: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { client: new CoreClient({ baseUrl: BASE, auth: { accessToken: async () => "t", refresh: async () => null }, timeoutMs: 1000, fetchImpl }), urls };
}

/** The string id is cast: the id parameters are typed number, the path builder must encode whatever arrives. */
const hostile = HOSTILE as unknown as number;

describe("core client path encoding", () => {
  it.each([
    ["jobStatus", (c: CoreClient) => jobStatus(c, hostile), `/jobs/${ENCODED}`],
    ["setKnown", (c: CoreClient) => setKnown(c, hostile), `/marks/${ENCODED}`],
    ["regenerateCourse", (c: CoreClient) => regenerateCourse(c, hostile), `/v1/courses/${ENCODED}/regenerate`],
    ["getTrack", (c: CoreClient) => getTrack(c, hostile), `/v1/tracks/${ENCODED}`],
    ["addGoalSource", (c: CoreClient) => addGoalSource(c, hostile, hostile, { kind: "text", label: "x", body: "" }), `/v1/tracks/${ENCODED}/goals/${ENCODED}/sources`],
    ["getSession", (c: CoreClient) => getSession(c, hostile), `/exam-mode/sessions/${ENCODED}`],
    ["listConceptAliases", (c: CoreClient) => libraryApi(c).listConceptAliases(hostile), `/concepts/${ENCODED}/aliases`],
    ["addConceptsToList", (c: CoreClient) => libraryApi(c).addConceptsToList(hostile, []), `/v1/lists/${ENCODED}/concepts`],
  ])("%s sends the id as one encoded path segment", async (_name, call, expectedPath) => {
    const { client, urls } = recordingClient();
    await call(client);
    expect(urls).toHaveLength(1);
    const url = new URL(urls[0]);
    expect(url.pathname).toBe(expectedPath);
    expect(url.search).toBe("");
    expect(url.hash).toBe("");
    expect(urls[0]).toContain(ENCODED);
  });
});
