import { describe, expect, it } from "vitest";
import {
  answerMatchQuestion,
  getMergeReason,
  listConceptMerges,
  listMatchQuestions,
  undoMerge,
} from "../src/coreClientMatch";
import { CoreClient } from "../src/coreClient";
import type { MatchQuestion, MergeReason } from "../src/coreClientTypes";
import { coreReply, fakeCoreFetch } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

function clientWith(handlers: Parameters<typeof fakeCoreFetch>[0]) {
  const fetchImpl = fakeCoreFetch(handlers);
  const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl });
  return { client, fetchImpl };
}

const QUESTION: MatchQuestion = {
  id: 3,
  from_concept_id: 10,
  to_concept_id: 11,
  answer: "heap",
  quote: "a heap is",
  model: null,
  prompt_version: null,
};

const MERGE: MergeReason = {
  id: 7,
  canonical_id: 10,
  merged_id: 11,
  quote: "heap",
  model: "m",
  prompt_version: "v1",
  undone: false,
};

describe("match questions", () => {
  it("listMatchQuestions GETs /v1/graph/match/questions and returns the open questions", async () => {
    const { client, fetchImpl } = clientWith({
      "GET /v1/graph/match/questions": () =>
        coreReply("GET /v1/graph/match/questions", [QUESTION]),
    });
    expect(await listMatchQuestions(client)).toEqual([QUESTION]);
    expect(fetchImpl.calls[0].method).toBe("GET");
    expect(fetchImpl.calls[0].url.pathname).toBe("/v1/graph/match/questions");
  });

  it("answerMatchQuestion accept POSTs the accept route for the question id", async () => {
    const { client, fetchImpl } = clientWith({
      "POST /v1/graph/match/questions/{question_id}/accept": () =>
        coreReply("POST /v1/graph/match/questions/{question_id}/accept", {
          id: 3,
          state: "accepted",
        }),
    });
    await answerMatchQuestion(client, 3, "accept");
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0].method).toBe("POST");
    expect(fetchImpl.calls[0].url.pathname).toBe(
      "/v1/graph/match/questions/3/accept",
    );
  });

  it("answerMatchQuestion reject POSTs the reject route for the question id", async () => {
    const { client, fetchImpl } = clientWith({
      "POST /v1/graph/match/questions/{question_id}/reject": () =>
        coreReply("POST /v1/graph/match/questions/{question_id}/reject", {
          id: 3,
          state: "rejected",
        }),
    });
    await answerMatchQuestion(client, 3, "reject");
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0].method).toBe("POST");
    expect(fetchImpl.calls[0].url.pathname).toBe(
      "/v1/graph/match/questions/3/reject",
    );
  });
});

describe("concept merges", () => {
  it("listConceptMerges GETs the merges of one concept", async () => {
    const { client, fetchImpl } = clientWith({
      "GET /v1/graph/concepts/{concept_id}/merges": () =>
        coreReply("GET /v1/graph/concepts/{concept_id}/merges", [MERGE]),
    });
    expect(await listConceptMerges(client, 10)).toEqual([MERGE]);
    expect(fetchImpl.calls[0].method).toBe("GET");
    expect(fetchImpl.calls[0].url.pathname).toBe(
      "/v1/graph/concepts/10/merges",
    );
  });

  it("getMergeReason GETs the merge by id and returns its reason", async () => {
    const { client, fetchImpl } = clientWith({
      "GET /v1/graph/merges/{merge_id}": () =>
        coreReply("GET /v1/graph/merges/{merge_id}", MERGE),
    });
    expect(await getMergeReason(client, 7)).toEqual(MERGE);
    expect(fetchImpl.calls[0].method).toBe("GET");
    expect(fetchImpl.calls[0].url.pathname).toBe("/v1/graph/merges/7");
  });

  it("undoMerge POSTs the undo route for the merge id", async () => {
    const { client, fetchImpl } = clientWith({
      "POST /v1/graph/merges/{merge_id}/undo": () =>
        coreReply("POST /v1/graph/merges/{merge_id}/undo", {
          ...MERGE,
          undone: true,
        }),
    });
    await undoMerge(client, 7);
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0].method).toBe("POST");
    expect(fetchImpl.calls[0].url.pathname).toBe("/v1/graph/merges/7/undo");
  });
});
