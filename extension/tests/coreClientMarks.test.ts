import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import {
  blockState,
  lessonCheck,
  listConceptMarks,
  listMarks,
  reviewConcepts,
  reviewTree,
  setConceptMark,
  setKnown,
} from "../src/coreClientMarks";
import { fakeCoreFetch, type CoreHandlers } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

/** A client over a fake core fetch answering the given typed routes. */
function marksClient(handlers: CoreHandlers) {
  const fetchImpl = fakeCoreFetch(handlers);
  const client = new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
  return { client, fetchImpl };
}

const conceptMarkRow = {
  concept_id: 3,
  label: "Recursion",
  state: "learning",
  evidence: "solved two exercises",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-02T10:00:00Z",
};

describe("listMarks", () => {
  it("sends GET /marks and returns the rows as the core sent them", async () => {
    const rows = [{ topic_id: 9, topic: "Loops", category: "Programming", status: "known" }];
    const { client, fetchImpl } = marksClient({ "GET /marks": () => rows });
    expect(await listMarks(client)).toEqual(rows);
    expect(fetchImpl.calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual(["GET /marks"]);
  });
});

describe("listConceptMarks", () => {
  it("returns the concept rows with their state narrowed", async () => {
    const { client } = marksClient({ "GET /concepts/marks": () => [conceptMarkRow] });
    expect(await listConceptMarks(client)).toEqual([conceptMarkRow]);
  });

  it("rejects a row whose state is not a concept mark state, naming the value", async () => {
    const { client } = marksClient({ "GET /concepts/marks": () => [{ ...conceptMarkRow, state: "bogus" }] });
    await expect(listConceptMarks(client)).rejects.toThrow('Unexpected concept mark state "bogus" from the core');
  });
});

describe("setConceptMark", () => {
  it("sends PUT /concepts/{id}/mark with the state and evidence as the body", async () => {
    const { client, fetchImpl } = marksClient({
      "PUT /concepts/{concept_id}/mark": () => ({ ...conceptMarkRow, state: "known" }),
    });
    const row = await setConceptMark(client, 3, "known", "explained it");
    expect(fetchImpl.calls[0]?.method).toBe("PUT");
    expect(fetchImpl.calls[0]?.url.pathname).toBe("/concepts/3/mark");
    expect(fetchImpl.calls[0]?.body).toEqual({ state: "known", evidence: "explained it" });
    expect(row.state).toBe("known");
  });

  it("sends an empty evidence when none is given", async () => {
    const { client, fetchImpl } = marksClient({
      "PUT /concepts/{concept_id}/mark": () => conceptMarkRow,
    });
    await setConceptMark(client, 3, "learning");
    expect(fetchImpl.calls[0]?.body).toEqual({ state: "learning", evidence: "" });
  });
});

describe("setKnown", () => {
  it("sends PUT /marks/{topic_id} with status known as the body", async () => {
    const { client, fetchImpl } = marksClient({
      "PUT /marks/{topic_id}": () => ({ category: "Programming", status: "known", topic: "Loops", topic_id: 9 }),
    });
    await setKnown(client, 9);
    expect(fetchImpl.calls[0]?.method).toBe("PUT");
    expect(fetchImpl.calls[0]?.url.pathname).toBe("/marks/9");
    expect(fetchImpl.calls[0]?.body).toEqual({ status: "known" });
  });
});

describe("blockState", () => {
  it("returns the block state the core derived", async () => {
    const { client, fetchImpl } = marksClient({ "POST /concepts/block-state": () => ({ state: "mixed" }) });
    expect(await blockState(client, [1, 2])).toBe("mixed");
    expect(fetchImpl.calls[0]?.body).toEqual({ concept_ids: [1, 2] });
  });

  it("rejects a block state outside the known set, naming the value", async () => {
    const { client } = marksClient({ "POST /concepts/block-state": () => ({ state: "unknown-kind" }) });
    await expect(blockState(client, [1])).rejects.toThrow('Unexpected block state "unknown-kind" from the core');
  });
});

describe("reviewTree", () => {
  it("sends GET /v1/review/tree with q, repeated states and comma-joined ids, and returns the tree", async () => {
    const tree = [
      {
        area: "Maths",
        counts: { new: 1, learning: 0, known: 2 },
        topics: [{ topicId: 3, topic: "Algebra", counts: { new: 1, learning: 0, known: 2 } }],
      },
    ];
    const { client, fetchImpl } = marksClient({ "GET /v1/review/tree": () => tree });
    const result = await reviewTree(client, { q: "sum", states: ["new", "known"], ids: [4, 9] });
    const call = fetchImpl.calls[0];
    expect(call?.method).toBe("GET");
    expect(call?.url.pathname).toBe("/v1/review/tree");
    expect(call?.url.searchParams.get("q")).toBe("sum");
    expect(call?.url.searchParams.getAll("state")).toEqual(["new", "known"]);
    expect(call?.url.searchParams.get("ids")).toBe("4,9");
    expect(result).toEqual(tree);
  });

  it("sends ids= for an empty ids set and no query when no filter is given", async () => {
    const { client, fetchImpl } = marksClient({ "GET /v1/review/tree": () => [] });
    await reviewTree(client, { ids: [] });
    expect(fetchImpl.calls[0]?.url.search).toBe("?ids=");
    await reviewTree(client);
    expect(fetchImpl.calls[1]?.url.search).toBe("");
  });
});

describe("reviewConcepts", () => {
  it("sends GET /v1/review/concepts with the filters, sort and order, and returns the rows", async () => {
    const rows = [
      {
        concept_id: 7,
        label: "sum",
        state: "learning",
        added_at: "2026-11-01T00:00:00",
        last_viewed_at: null,
        relevance: 2,
      },
    ];
    const { client, fetchImpl } = marksClient({ "GET /v1/review/concepts": () => rows });
    const result = await reviewConcepts(client, {
      q: "su",
      states: ["learning"],
      ids: [7],
      sort: "relevance",
      order: "desc",
    });
    const call = fetchImpl.calls[0];
    expect(call?.method).toBe("GET");
    expect(call?.url.pathname).toBe("/v1/review/concepts");
    expect(call?.url.searchParams.get("q")).toBe("su");
    expect(call?.url.searchParams.getAll("state")).toEqual(["learning"]);
    expect(call?.url.searchParams.get("ids")).toBe("7");
    expect(call?.url.searchParams.get("sort")).toBe("relevance");
    expect(call?.url.searchParams.get("order")).toBe("desc");
    expect(result).toEqual(rows);
  });
});

describe("lessonCheck", () => {
  it("posts the concept ids to /lesson-check and returns the results in input order", async () => {
    const results = [
      { concept_id: 3, label: "fractions", state: "abstain", source: "none", evidence: "" },
      { concept_id: 4, label: "sum", state: "learning", source: "mark", evidence: "marked" },
    ];
    const { client, fetchImpl } = marksClient({ "POST /lesson-check": () => ({ results }) });
    expect(await lessonCheck(client, [3, 4])).toEqual(results);
    expect(fetchImpl.calls[0]?.method).toBe("POST");
    expect(fetchImpl.calls[0]?.url.pathname).toBe("/lesson-check");
    expect(fetchImpl.calls[0]?.body).toEqual({ concept_ids: [3, 4] });
  });

  it("joins a retrieval evidence list into its source refs", async () => {
    const { client } = marksClient({
      "POST /lesson-check": () => ({
        results: [
          {
            concept_id: 3,
            label: "fractions",
            state: "known",
            source: "retrieval",
            evidence: [
              { source_ref: "a", score: 0.9 },
              { source_ref: "b", score: 0.7 },
            ],
          },
        ],
      }),
    });
    expect(await lessonCheck(client, [3])).toEqual([
      { concept_id: 3, label: "fractions", state: "known", source: "retrieval", evidence: "a, b" },
    ]);
  });

  it("accepts a mark state the core passes through and rejects an unknown state, naming the value", async () => {
    const { client } = marksClient({
      "POST /lesson-check": () => ({
        results: [{ concept_id: 3, label: "fractions", state: "new", source: "mark", evidence: "" }],
      }),
    });
    expect(await lessonCheck(client, [3])).toEqual([
      { concept_id: 3, label: "fractions", state: "new", source: "mark", evidence: "" },
    ]);
    const bogus = marksClient({
      "POST /lesson-check": () => ({
        results: [{ concept_id: 3, label: "fractions", state: "bogus", source: "mark", evidence: "" }],
      }),
    });
    await expect(lessonCheck(bogus.client, [3])).rejects.toThrow('Unexpected lesson check state "bogus" from the core');
  });
});
