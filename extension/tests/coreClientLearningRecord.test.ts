import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import { answerLowerQuestion, getConceptRecord, listLowerQuestions } from "../src/coreClientLearningRecord";
import { fakeCoreFetch } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

/** A client over a fake core that answers every learning-record route with a small fixed body. */
function clientWithFake() {
  const fetchImpl = fakeCoreFetch({
    "GET /v1/learning-record/concepts/{concept_id}": () => ({
      label: "heap",
      state: "known",
      confidence: null,
      source: null,
      updated_at: null,
      evidence: [],
    }),
    "GET /v1/learning-record/questions": () => [],
    "POST /v1/learning-record/questions/{question_id}/answer": () => ({ concept_id: 10, state: "learning" }),
  });
  return { client: new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl }), fetchImpl };
}

describe("coreClientLearningRecord", () => {
  it("getConceptRecord_sends_get_to_the_concept_path", async () => {
    const { client, fetchImpl } = clientWithFake();
    await getConceptRecord(client, 10);
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0]?.method).toBe("GET");
    expect(fetchImpl.calls[0]?.url.pathname).toBe("/v1/learning-record/concepts/10");
  });

  it("listLowerQuestions_sends_get_to_the_questions_path", async () => {
    const { client, fetchImpl } = clientWithFake();
    await listLowerQuestions(client);
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0]?.method).toBe("GET");
    expect(fetchImpl.calls[0]?.url.pathname).toBe("/v1/learning-record/questions");
  });

  it("answerLowerQuestion_posts_the_lower_flag_to_the_question_path", async () => {
    const { client, fetchImpl } = clientWithFake();
    await answerLowerQuestion(client, 5, true);
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0]?.method).toBe("POST");
    expect(fetchImpl.calls[0]?.url.pathname).toBe("/v1/learning-record/questions/5/answer");
    expect(fetchImpl.calls[0]?.body).toEqual({ lower: true });
  });
});
