import { afterEach, describe, expect, it, vi } from "vitest";
import { answerMatchQuestion, undoMerge } from "../src/coreClientMatch";
import { CoreClient } from "../src/coreClient";
import type { MatchQuestion, MergeReason } from "../src/coreClientTypes";
import type { PanelState } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelHandlers } from "../src/types";
import { mountPreact } from "../src/ui/jsx/mount";
import { MergeReasonRow } from "../src/ui/panel/matchQuestion";
import { TEXT_MATCH } from "../src/ui/strings";
import { fakeCoreFetch } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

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
  quote: "a heap is a tree",
  model: "local-7b",
  prompt_version: "v1",
  undone: false,
};

function clientWithNoBody(route: "POST /v1/graph/match/questions/{question_id}/accept" | "POST /v1/graph/match/questions/{question_id}/reject" | "POST /v1/graph/merges/{merge_id}/undo") {
  return fakeCoreFetch({ [route]: () => new Response(null, { status: 204 }) });
}

function coreClientOn(fetchImpl: ReturnType<typeof clientWithNoBody>): CoreClient {
  return new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl });
}

/** Button elements of a host, by visible label. */
function buttonLabelled(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll("button")).find((b) => b.textContent === label);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("match question calls", () => {
  it("accept sends one POST to the accept route of that question", async () => {
    const fetchImpl = clientWithNoBody("POST /v1/graph/match/questions/{question_id}/accept");
    await answerMatchQuestion(coreClientOn(fetchImpl), 3, "accept");
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0]?.method).toBe("POST");
    expect(fetchImpl.calls[0]?.url.pathname).toBe("/v1/graph/match/questions/3/accept");
  });

  it("reject sends one POST to the reject route of that question", async () => {
    const fetchImpl = clientWithNoBody("POST /v1/graph/match/questions/{question_id}/reject");
    await answerMatchQuestion(coreClientOn(fetchImpl), 3, "reject");
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0]?.url.pathname).toBe("/v1/graph/match/questions/3/reject");
  });
});

describe("merge detail", () => {
  it("shows the quote and the model of the merge", () => {
    const host = mountPreact(MergeReasonRow, { merge: MERGE, onUndo: vi.fn() });
    expect(host.querySelector(".merge-quote")?.textContent).toBe("a heap is a tree");
    expect(host.querySelector(".merge-model")?.textContent).toBe("local-7b");
  });

  it("shows nothing for an undone merge", () => {
    const host = mountPreact(MergeReasonRow, { merge: { ...MERGE, undone: true }, onUndo: vi.fn() });
    expect(host.textContent).toBe("");
  });

  it("calls onUndo with the merge id when the undo button is clicked", () => {
    const onUndo = vi.fn();
    const host = mountPreact(MergeReasonRow, { merge: MERGE, onUndo });
    buttonLabelled(host, TEXT_MATCH.undo)?.click();
    expect(onUndo).toHaveBeenCalledWith(7);
  });

  it("undo sends one POST to the undo route of that merge", async () => {
    const fetchImpl = clientWithNoBody("POST /v1/graph/merges/{merge_id}/undo");
    await undoMerge(coreClientOn(fetchImpl), 7);
    expect(fetchImpl.calls).toHaveLength(1);
    expect(fetchImpl.calls[0]?.method).toBe("POST");
    expect(fetchImpl.calls[0]?.url.pathname).toBe("/v1/graph/merges/7/undo");
  });
});

/** Handlers the Scan tab render calls for the match block; the rest are never called here. */
function tabHandlers(overrides: Partial<PanelHandlers>): PanelHandlers {
  return {
    onTab: vi.fn(),
    onSignIn: vi.fn(),
    onDisconnect: vi.fn(),
    onChangeServer: vi.fn(),
    onCancelChange: vi.fn(),
    onKnown: vi.fn(async () => "saved" as const),
    onScan: vi.fn(async () => {}),
    onReview: vi.fn(async () => {}),
    onSetConcept: vi.fn(async () => {}),
    onCloseReview: vi.fn(),
    onOpenCourse: vi.fn(async () => {}),
    onOpenCoursePreview: vi.fn(async () => {}),
    onDeleteCourse: vi.fn(async () => {}),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(),
    ...overrides,
  };
}

function scanState(): PanelState {
  return { session: null, status: { kind: "idle" }, matchQuestions: [QUESTION], mergeReasons: [MERGE] };
}

describe("match block on the scan tab", () => {
  it("shows the merge and no open question text when the state has both", () => {
    const tab = renderScanTab(scanState(), tabHandlers({ onMatchAnswer: vi.fn(), onUndoMerge: vi.fn() }));
    expect(tab.querySelector(".merge-quote")?.textContent).toBe("a heap is a tree");
    expect(tab.querySelector(".match-question")).toBeNull();
    expect(tab.querySelector(".match-question-text")).toBeNull();
    expect(tab.textContent).not.toContain("the same as this word");
    expect(tab.textContent).not.toContain("the same concept as this word");
    expect(buttonLabelled(tab, TEXT_MATCH.accept)).toBeUndefined();
    expect(buttonLabelled(tab, TEXT_MATCH.reject)).toBeUndefined();
  });

  it("sends undo with the merge id from the mounted merge row", () => {
    const onUndoMerge = vi.fn();
    const tab = renderScanTab(scanState(), tabHandlers({ onMatchAnswer: vi.fn(), onUndoMerge }));
    buttonLabelled(tab, TEXT_MATCH.undo)?.click();
    expect(onUndoMerge).toHaveBeenCalledWith(7);
  });

  it("keeps the merge row and raises no unhandled rejection when the core refuses the undo", async () => {
    const onUndoMerge = vi.fn(async () => {
      throw new Error("refused");
    });
    const tab = renderScanTab(scanState(), tabHandlers({ onMatchAnswer: vi.fn(), onUndoMerge }));
    buttonLabelled(tab, TEXT_MATCH.undo)?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onUndoMerge).toHaveBeenCalledWith(7);
    expect(buttonLabelled(tab, TEXT_MATCH.undo)).toBeDefined();
  });

  it("mounts nothing when the client handlers are not set", () => {
    const tab = renderScanTab(scanState(), tabHandlers({}));
    expect(tab.querySelector(".merge-reason")).toBeNull();
  });
});
