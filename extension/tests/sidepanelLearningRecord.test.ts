import { describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import type { ConceptRecord, OpenQuestion } from "../src/coreClientLearningRecord";
import { clearPanelSession } from "../src/sidepanelHandlers";
import { buildLearningRecordHandlers } from "../src/sidepanelLearningRecord";
import type { PanelState } from "../src/sidepanelState";
import { fakeCoreFetch, type CoreHandlers } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

const QUESTION: OpenQuestion = {
  id: 5,
  concept_id: 10,
  label: "heap",
  kind: "lower",
  outcome: "wrong",
  detail: "a heap is a list",
  asked: "what is a heap",
  answer: "a list",
  time: "2026-01-01T00:00:00Z",
};

const OTHER_QUESTION: OpenQuestion = { ...QUESTION, id: 6, concept_id: 11, label: "stack" };

const RECORD: ConceptRecord = {
  label: "heap",
  state: "known",
  confidence: null,
  source: null,
  updated_at: null,
  evidence: [],
};

/** A panel state with an open session, the way the Today tab sees it. */
function stateWith(overrides: Partial<PanelState> = {}): PanelState {
  return { session: { baseUrl: BASE }, status: { kind: "idle" }, ...overrides };
}

/** The fake core's routes: the question list, the answer and the concept record. */
function routes(overrides: CoreHandlers = {}): CoreHandlers {
  return {
    "GET /v1/learning-record/questions": () => [QUESTION],
    "POST /v1/learning-record/questions/{question_id}/answer": () => ({ concept_id: 10, state: "learning" }),
    "GET /v1/learning-record/concepts/{concept_id}": () => RECORD,
    ...overrides,
  };
}

/** Handlers over one state. `fetchImpl` is the fake core; null makes the client null (signed out). */
function handlersOver(state: PanelState, fetchImpl: typeof fetch | null, userMessage = () => "refused text") {
  const draw = vi.fn();
  const client = fetchImpl === null ? null : new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl });
  const handlers = buildLearningRecordHandlers({ state, draw, client: () => client, userMessage });
  return { handlers, draw };
}

/** A fake core whose every call waits until `release` runs: the reply stays in flight until then. */
function heldFetch(inner: typeof fetch): { fetchImpl: typeof fetch; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fetchImpl: typeof fetch = async (input, init) => {
    await gate;
    return inner(input, init);
  };
  return { fetchImpl, release };
}

describe("sidepanelLearningRecord", () => {
  it("loadLowerQuestions_fills_the_list_when_today_opens", async () => {
    const state = stateWith();
    const fetchImpl = fakeCoreFetch(routes());
    const { handlers } = handlersOver(state, fetchImpl);

    await handlers.loadLowerQuestions();

    expect(state.lowerQuestions).toEqual([QUESTION]);
  });

  it("loadLowerQuestions_sends_nothing_when_signed_out", async () => {
    const state = stateWith({ session: null, lowerQuestions: [QUESTION] });
    const { handlers } = handlersOver(state, null);

    await handlers.loadLowerQuestions();

    expect(state.lowerQuestions).toEqual([]);
  });

  it("loadLowerQuestions_sends_nothing_in_exam_mode", async () => {
    const state = stateWith({ examMode: true, lowerQuestions: [QUESTION] });
    const fetchImpl = fakeCoreFetch(routes());
    const { handlers } = handlersOver(state, fetchImpl);

    await handlers.loadLowerQuestions();

    expect(fetchImpl.calls).toHaveLength(0);
    expect(state.lowerQuestions).toEqual([]);
  });

  it("loadLowerQuestions_sends_nothing_when_the_exam_mode_read_failed", async () => {
    const state = stateWith({ examReadFailed: true, lowerQuestions: [QUESTION] });
    const fetchImpl = fakeCoreFetch(routes());
    const { handlers } = handlersOver(state, fetchImpl);

    await handlers.loadLowerQuestions();

    expect(fetchImpl.calls).toHaveLength(0);
    expect(state.lowerQuestions).toEqual([]);
  });

  it("loadLowerQuestions_failed_read_keeps_the_last_list_and_throws_nothing", async () => {
    const state = stateWith({ lowerQuestions: [QUESTION] });
    const fetchImpl = fakeCoreFetch(
      routes({ "GET /v1/learning-record/questions": () => new Response(null, { status: 500 }) }),
    );
    const { handlers } = handlersOver(state, fetchImpl);

    await expect(handlers.loadLowerQuestions()).resolves.toBeUndefined();

    expect(state.lowerQuestions).toEqual([QUESTION]);
  });

  it("onAnswerLowerQuestion_sends_one_call_then_removes_the_question_and_reloads", async () => {
    let questions: OpenQuestion[] = [QUESTION, OTHER_QUESTION];
    const state = stateWith({ lowerQuestions: [QUESTION, OTHER_QUESTION] });
    const fetchImpl = fakeCoreFetch(
      routes({
        "GET /v1/learning-record/questions": () => [...questions],
        "POST /v1/learning-record/questions/{question_id}/answer": () => {
          questions = [OTHER_QUESTION];
          return { concept_id: 10, state: "learning" };
        },
      }),
    );
    const { handlers } = handlersOver(state, fetchImpl);

    await handlers.onAnswerLowerQuestion(5, true);

    const posts = fetchImpl.calls.filter((call) => call.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ lower: true });
    expect(state.lowerQuestions).toEqual([OTHER_QUESTION]);
  });

  it("onAnswerLowerQuestion_ignores_a_second_press_while_the_call_runs", async () => {
    const state = stateWith({ lowerQuestions: [QUESTION] });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inner = fakeCoreFetch(routes());
    const fetchImpl: typeof fetch = async (input, init) => {
      await gate;
      return inner(input, init);
    };
    const { handlers } = handlersOver(state, fetchImpl);

    const first = handlers.onAnswerLowerQuestion(5, false);
    await handlers.onAnswerLowerQuestion(5, false);
    release();
    await first;

    expect(inner.calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("onAnswerLowerQuestion_refused_keeps_the_question_and_sets_its_message", async () => {
    const state = stateWith({ lowerQuestions: [QUESTION] });
    const fetchImpl = fakeCoreFetch(
      routes({
        "POST /v1/learning-record/questions/{question_id}/answer": () =>
          new Response(JSON.stringify({ detail: "nope" }), { status: 400, headers: { "Content-Type": "application/json" } }),
      }),
    );
    const { handlers } = handlersOver(state, fetchImpl);

    await handlers.onAnswerLowerQuestion(5, true);

    expect(state.lowerQuestions).toEqual([QUESTION]);
    expect(state.lowerQuestionError).toBe("refused text");
  });

  it("loadLowerQuestions_drops_a_stale_refused_message_with_the_fresh_list", async () => {
    const state = stateWith({ lowerQuestions: [], lowerQuestionError: "refused text" });
    const fetchImpl = fakeCoreFetch(routes({ "GET /v1/learning-record/questions": () => [QUESTION] }));
    const { handlers } = handlersOver(state, fetchImpl);

    await handlers.loadLowerQuestions();

    expect(state.lowerQuestions).toEqual([QUESTION]);
    expect(state.lowerQuestionError).toBeUndefined();
  });

  it("onAnswerLowerQuestion_409_reloads_the_list_without_a_message", async () => {
    let questions: OpenQuestion[] = [QUESTION];
    const state = stateWith({ lowerQuestions: [QUESTION] });
    const fetchImpl = fakeCoreFetch(
      routes({
        "GET /v1/learning-record/questions": () => [...questions],
        "POST /v1/learning-record/questions/{question_id}/answer": () => {
          questions = [];
          return new Response(JSON.stringify({ detail: "question already answered" }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          });
        },
      }),
    );
    const { handlers } = handlersOver(state, fetchImpl);

    await handlers.onAnswerLowerQuestion(5, true);

    expect(state.lowerQuestions).toEqual([]);
    expect(state.lowerQuestionError).toBeUndefined();
  });

  it("onToggleConceptEvidence_opens_with_the_record_then_closes", async () => {
    const state = stateWith();
    const fetchImpl = fakeCoreFetch(routes());
    const { handlers } = handlersOver(state, fetchImpl);

    await handlers.onToggleConceptEvidence(10);
    expect(state.conceptEvidence).toEqual({ conceptId: 10, record: RECORD, error: null });

    await handlers.onToggleConceptEvidence(10);
    expect(state.conceptEvidence).toBeNull();
  });

  it("onToggleConceptEvidence_late_reply_for_a_closed_concept_changes_nothing", async () => {
    const state = stateWith();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inner = fakeCoreFetch(routes());
    const fetchImpl: typeof fetch = async (input, init) => {
      await gate;
      return inner(input, init);
    };
    const { handlers } = handlersOver(state, fetchImpl);

    const opening = handlers.onToggleConceptEvidence(10);
    await handlers.onToggleConceptEvidence(10);
    release();
    await opening;

    expect(state.conceptEvidence).toBeNull();
  });

  it("onReloadConceptEvidence_loads_the_open_concept_again", async () => {
    const state = stateWith();
    const fetchImpl = fakeCoreFetch(routes());
    const { handlers } = handlersOver(state, fetchImpl);
    await handlers.onToggleConceptEvidence(10);

    await handlers.onReloadConceptEvidence(10);

    expect(fetchImpl.calls).toHaveLength(2);
    expect(state.conceptEvidence).toEqual({ conceptId: 10, record: RECORD, error: null });
  });

  it("onReloadConceptEvidence_leaves_closed_or_other_evidence_alone", async () => {
    const state = stateWith();
    const fetchImpl = fakeCoreFetch(routes());
    const { handlers } = handlersOver(state, fetchImpl);
    await handlers.onToggleConceptEvidence(10);
    await handlers.onToggleConceptEvidence(10);

    await handlers.onReloadConceptEvidence(10);
    expect(state.conceptEvidence).toBeNull();

    await handlers.onToggleConceptEvidence(11);
    await handlers.onReloadConceptEvidence(10);

    expect(state.conceptEvidence?.conceptId).toBe(11);
    expect(fetchImpl.calls).toHaveLength(2);
  });

  it("loadLowerQuestions_read_in_flight_when_the_session_is_dropped_writes_no_questions", async () => {
    const state = stateWith();
    const held = heldFetch(fakeCoreFetch(routes()));
    const { handlers } = handlersOver(state, held.fetchImpl);

    const loading = handlers.loadLowerQuestions();
    clearPanelSession(state);
    held.release();
    await loading;

    expect(state.lowerQuestions).toBeUndefined();
  });

  it("loadLowerQuestions_read_in_flight_when_the_session_is_replaced_writes_no_questions", async () => {
    const state = stateWith();
    const held = heldFetch(fakeCoreFetch(routes()));
    const { handlers } = handlersOver(state, held.fetchImpl);

    const loading = handlers.loadLowerQuestions();
    clearPanelSession(state);
    state.session = { baseUrl: BASE };
    held.release();
    await loading;

    expect(state.lowerQuestions).toBeUndefined();
  });

  it("onAnswerLowerQuestion_success_in_flight_when_the_session_is_dropped_writes_nothing", async () => {
    const state = stateWith({ lowerQuestions: [QUESTION, OTHER_QUESTION] });
    const held = heldFetch(fakeCoreFetch(routes()));
    const { handlers } = handlersOver(state, held.fetchImpl);

    const answering = handlers.onAnswerLowerQuestion(5, false);
    clearPanelSession(state);
    held.release();
    await answering;

    expect(state.lowerQuestions).toBeUndefined();
    expect(state.lowerQuestionError).toBeUndefined();
  });

  it("onAnswerLowerQuestion_refusal_in_flight_when_the_session_is_dropped_sets_no_message", async () => {
    const state = stateWith({ lowerQuestions: [QUESTION] });
    const held = heldFetch(
      fakeCoreFetch(
        routes({ "POST /v1/learning-record/questions/{question_id}/answer": () => new Response(null, { status: 422 }) }),
      ),
    );
    const { handlers } = handlersOver(state, held.fetchImpl);

    const answering = handlers.onAnswerLowerQuestion(5, false);
    clearPanelSession(state);
    held.release();
    await answering;

    expect(state.lowerQuestionError).toBeUndefined();
  });

  it("onAnswerLowerQuestion_409_in_flight_when_the_session_is_dropped_writes_no_list", async () => {
    const state = stateWith({ lowerQuestions: [QUESTION] });
    const held = heldFetch(
      fakeCoreFetch(
        routes({ "POST /v1/learning-record/questions/{question_id}/answer": () => new Response(null, { status: 409 }) }),
      ),
    );
    const { handlers } = handlersOver(state, held.fetchImpl);

    const answering = handlers.onAnswerLowerQuestion(5, false);
    clearPanelSession(state);
    held.release();
    await answering;

    expect(state.lowerQuestions).toBeUndefined();
    expect(state.lowerQuestionError).toBeUndefined();
  });

  it("onToggleConceptEvidence_reply_in_flight_when_the_session_is_dropped_changes_nothing", async () => {
    const state = stateWith();
    const held = heldFetch(fakeCoreFetch(routes()));
    const { handlers } = handlersOver(state, held.fetchImpl);

    const opening = handlers.onToggleConceptEvidence(10);
    clearPanelSession(state);
    held.release();
    await opening;

    expect(state.conceptEvidence).toBeNull();
  });
});
