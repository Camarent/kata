import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import { getClassification, topicOverview } from "../src/coreClientConcepts";
import { coreReply, fakeCoreFetch } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

function clientWith(handlers: Parameters<typeof fakeCoreFetch>[0]) {
  const fetchImpl = fakeCoreFetch(handlers);
  return { client: new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl }), fetchImpl };
}

describe("getClassification", () => {
  it("GETs /scan/classification with the page_key query and returns the classification as the core sent it", async () => {
    const pageKey = "https://ex.test/p?a=1&b=2";
    const { client, fetchImpl } = clientWith({
      "GET /scan/classification": () => ({
        area_id: 3,
        topic_id: 7,
        area: "Maths",
        topic: "Algebra",
        candidates: [{ topic_id: 8, area: "Maths", topic: "Geometry" }],
      }),
    });
    const out = await getClassification(client, pageKey);
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0].method).toBe("GET");
    expect(fetchImpl.calls[0].url.pathname).toBe("/scan/classification");
    expect(fetchImpl.calls[0].url.searchParams.get("page_key")).toBe(pageKey);
    expect(out).toEqual({
      area_id: 3,
      topic_id: 7,
      area: "Maths",
      topic: "Algebra",
      candidates: [{ topic_id: 8, area: "Maths", topic: "Geometry" }],
    });
  });

  it("returns null on a 404 from the core", async () => {
    const { client } = clientWith({
      "GET /scan/classification": () => new Response(null, { status: 404 }),
    });
    expect(await getClassification(client, "https://ex.test/none")).toBeNull();
  });

  it("types its reply through coreReply", async () => {
    const { client } = clientWith({
      "GET /scan/classification": () =>
        coreReply("GET /scan/classification", {
          area_id: 1,
          topic_id: 2,
          area: "A",
          topic: "T",
          candidates: [],
        }),
    });
    const out = await getClassification(client, "k");
    expect(out?.area_id).toBe(1);
  });
});

describe("topicOverview", () => {
  it("GETs /scan/overview with the topic_id query and maps the counts and concepts", async () => {
    const { client, fetchImpl } = clientWith({
      "GET /scan/overview": () => ({
        topicId: 7,
        area: "Maths",
        topic: "Algebra",
        counts: { new: 1, learning: 2, known: 3 },
        concepts: [{ conceptId: 40, label: "sum", state: "known" }],
      }),
    });
    const out = await topicOverview(client, 7);
    expect(fetchImpl.calls[0].url.pathname).toBe("/scan/overview");
    expect(fetchImpl.calls[0].url.searchParams.get("topic_id")).toBe("7");
    expect(out).toEqual({
      topicId: 7,
      area: "Maths",
      topic: "Algebra",
      counts: { new: 1, learning: 2, known: 3 },
      concepts: [{ conceptId: 40, label: "sum", state: "known" }],
    });
  });
});
