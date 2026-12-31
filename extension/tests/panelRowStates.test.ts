import { describe, expect, it, vi } from "vitest";
import type { CoreClient, GraphPageOut, GraphTopicOut } from "../src/coreClient";
import type { PageMarks, ConceptMark } from "../src/coreClientTypes";
import { createRowLoader, type RowsClient } from "../src/sidepanelRows";
import type { PanelState } from "../src/sidepanelState";
import { scanHandlers } from "../src/sidepanelScan";
import { markQuizConceptKnown, recordConceptState } from "../src/sidepanelMiniQuiz";
import type { PanelMessage } from "../src/messages";
import { startRun } from "../src/ui/choiceQuizRun";

/**
 * The concept marks and definitions the panel loads with the page rows: the row loader (queue) and the
 * stored-rows read on panel open (loadStoredGraph) fill them; a failed marks read keeps what is shown;
 * exam mode reads neither; a scan clears them with the graph.
 */

const session = { baseUrl: "http://localhost:8000", token: "t" };

const PAGE = {
  pageKey: "https://ex.test/p",
  url: "https://ex.test/p",
  title: "Example",
  text: "Body text",
};

const GRAPH_PAGE: GraphPageOut = {
  page_key: PAGE.pageKey,
  concepts: [{ id: 7, name: "Pregel", trust: "high" }],
  contexts: [],
  mentions: [],
  points: [],
};

const GRAPH_TOPICS: GraphTopicOut[] = [];

/** One concept mark row as `GET /concepts/marks` answers it. */
function mark(conceptId: number, state: string): ConceptMark {
  return {
    concept_id: conceptId,
    label: `concept ${conceptId}`,
    state,
    evidence: "",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
}

/** The page's stored marks as `GET /scan/marks` answers them: concept 7 carries a definition. */
const PAGE_MARKS: PageMarks = {
  area: "Area",
  area_id: 1,
  topic: "Topic",
  topic_id: 2,
  blocks: [
    {
      block_hash: "h1",
      concepts: [
        {
          also_known_as: [],
          concept_id: 7,
          definition: "A graph engine.",
          label: "Pregel",
          state: "known",
          word: "Pregel",
        },
      ],
    },
  ],
};

/** A rows client whose calls the tests count; each answer can be replaced. */
function rowsClient(overrides: {
  marks?: () => Promise<ConceptMark[]>;
  pageMarks?: () => Promise<PageMarks | null>;
} = {}) {
  return {
    graphPage: vi.fn(async (_pageKey: string) => GRAPH_PAGE),
    graphTopics: vi.fn(async () => GRAPH_TOPICS),
    listConceptMarks: vi.fn(overrides.marks ?? (async () => [mark(7, "known")])),
    getPageMarks: vi.fn(overrides.pageMarks ?? (async (_pageKey: string) => PAGE_MARKS)),
  };
}

type FakeClient = ReturnType<typeof rowsClient>;

/** A panel api whose page read answers PAGE. */
function makeApi() {
  return {
    runtime: {
      sendMessage: async (message: { type: string }) => {
        if (message.type === "panel:scanPage") return { ok: true as const, data: PAGE };
        return { ok: true as const, data: undefined };
      },
    },
  };
}

function stateWith(): PanelState {
  return { session, status: { kind: "idle" } };
}

/** The row loader over the state, with the fake client and exam mode off. */
function loaderFor(state: PanelState, client: FakeClient) {
  return createRowLoader({
    api: makeApi(),
    state,
    draw: () => {},
    graph: { client: () => client as unknown as RowsClient },
    examOn: () => state.examMode === true,
  });
}

describe("C1: a row load fills the concept mark states and the definitions by concept id", () => {
  it("loads_concept_states_and_definitions_with_the_page_rows", async () => {
    const state = stateWith();
    const client = rowsClient({ marks: async () => [mark(7, "known")] });
    const loader = loaderFor(state, client);

    const result = await loader.queue();

    expect(result).toBe("loaded");
    expect(state.conceptStates?.get(7)).toBe("known");
    expect(state.definitions?.get(7)).toBe("A graph engine.");
  });

  it("treats_a_concept_with_no_mark_as_absent_from_the_states", async () => {
    const state = stateWith();
    const client = rowsClient({ marks: async () => [mark(7, "known")] });
    const loader = loaderFor(state, client);

    await loader.queue();

    expect(state.conceptStates?.has(8)).toBe(false);
  });

  it("holds_no_definitions_when_the_page_has_no_marks", async () => {
    const state = stateWith();
    const client = rowsClient({ pageMarks: async () => null });
    const loader = loaderFor(state, client);

    const result = await loader.queue();

    expect(result).toBe("loaded");
    expect(state.definitions?.size).toBe(0);
  });
});

describe("C2: the stored-rows read on panel open fills the same two fields", () => {
  it("loadStoredGraph_fills_concept_states_and_definitions", async () => {
    const state = stateWith();
    const client = rowsClient();
    const scan = scanHandlers({
      api: makeApi(),
      state,
      draw: () => {},
      graph: { client: () => client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks"> },
    });

    await scan.loadStoredGraph();

    expect(state.conceptStates?.get(7)).toBe("known");
    expect(state.definitions?.get(7)).toBe("A graph engine.");
  });
});

describe("C1b: a row load keeps a concept write accepted while it runs", () => {
  it("row_load_keeps_a_mark_known_accepted_while_it_runs", async () => {
    const state = stateWith();
    let releaseMarks: () => void = () => {};
    const marksReleased = new Promise<void>((resolve) => {
      releaseMarks = resolve;
    });
    const client = rowsClient({
      marks: async () => {
        await marksReleased;
        return [mark(7, "known")];
      },
    });
    const loader = loaderFor(state, client);

    const load = loader.queue();
    recordConceptState(state, 8, "known");
    releaseMarks();
    await load;

    expect(state.conceptStates?.get(8)).toBe("known");
    expect(state.conceptStates?.get(7)).toBe("known");
  });

  it("row_load_keeps_the_write_over_an_earlier_state_of_the_same_concept", async () => {
    const state = stateWith();
    state.conceptStates = new Map([[8, "learning"]]);
    let releaseMarks: () => void = () => {};
    const marksReleased = new Promise<void>((resolve) => {
      releaseMarks = resolve;
    });
    const client = rowsClient({
      marks: async () => {
        await marksReleased;
        return [mark(7, "known")];
      },
    });
    const loader = loaderFor(state, client);

    const load = loader.queue();
    recordConceptState(state, 8, "known");
    releaseMarks();
    await load;

    expect(state.conceptStates?.get(8)).toBe("known");
    expect(state.conceptStates?.get(7)).toBe("known");
  });
});

describe("C3: a failed marks read is a failed row load that keeps what is shown", () => {
  it("keeps_the_earlier_states_and_graph_when_the_marks_read_fails", async () => {
    const state = stateWith();
    let failMarks = false;
    const client = rowsClient({
      marks: async () => {
        if (failMarks) throw new Error("marks read refused");
        return [mark(7, "known")];
      },
    });
    const loader = loaderFor(state, client);
    await loader.queue();

    failMarks = true;
    const result = await loader.queue();

    expect(result).toBe("failed");
    expect(state.conceptStates?.get(7)).toBe("known");
    expect(state.graph).toEqual(GRAPH_PAGE);
  });

  it("leaves_the_states_and_definitions_undefined_when_the_first_marks_read_fails", async () => {
    const state = stateWith();
    const client = rowsClient({
      marks: async () => {
        throw new Error("marks read refused");
      },
    });
    const loader = loaderFor(state, client);

    const result = await loader.queue();

    expect(result).toBe("failed");
    expect(state.conceptStates).toBeUndefined();
    expect(state.definitions).toBeUndefined();
  });
});

describe("C4: exam mode reads neither marks nor definitions, and a scan clears both fields", () => {
  it("reads_no_marks_or_definitions_while_exam_mode_is_on", async () => {
    const state = stateWith();
    state.examMode = true;
    const client = rowsClient();
    const loader = loaderFor(state, client);

    const result = await loader.queue();

    expect(result).toBe("skipped");
    expect(client.listConceptMarks).not.toHaveBeenCalled();
    expect(client.getPageMarks).not.toHaveBeenCalled();
    expect(state.conceptStates).toBeUndefined();
  });

  it("loadStoredGraph_reads_no_marks_while_exam_mode_is_on", async () => {
    const state = stateWith();
    state.examMode = true;
    const client = rowsClient();
    const scan = scanHandlers({
      api: makeApi(),
      state,
      draw: () => {},
      graph: { client: () => client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks"> },
    });

    await scan.loadStoredGraph();

    expect(client.listConceptMarks).not.toHaveBeenCalled();
    expect(client.getPageMarks).not.toHaveBeenCalled();
  });

  it("onScan_clears_concept_states_and_definitions_with_the_graph", async () => {
    const state = stateWith();
    state.conceptStates = new Map([[7, "known"]]);
    state.definitions = new Map([[7, "A graph engine."]]);
    const client = rowsClient();
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => ({ ok: false as const, error: "scan refused" }),
        },
      },
      state,
      draw: () => {},
      graph: { client: () => client as unknown as Pick<CoreClient, "graphPage" | "graphTopics" | "listConceptMarks" | "getPageMarks"> },
    });

    await scan.onScan();

    expect(state.conceptStates).toBeUndefined();
    expect(state.definitions).toBeUndefined();
  });
});

describe("an accepted concept write puts its state into the panel states, so the counts exclude it", () => {
  it("recordConceptState_sets_the_written_state_and_keeps_the_other_states", () => {
    const state = stateWith();
    state.conceptStates = new Map([[7, "learning"]]);
    const before = state.conceptStates;

    recordConceptState(state, 8, "known");

    expect(state.conceptStates?.get(7)).toBe("learning");
    expect(state.conceptStates?.get(8)).toBe("known");
    expect(before.has(8)).toBe(false);
  });

  it("markQuizConceptKnown_records_known_after_the_write_is_accepted", async () => {
    const state = stateWith();
    state.reviewQuiz = { status: "ready", run: startRun([]) };
    const sent: PanelMessage[] = [];
    // The reply carries no value: setConcept resolves void.
    const send = async <T,>(message: PanelMessage): Promise<T> => {
      sent.push(message);
      return undefined as T;
    };

    markQuizConceptKnown(state, send, () => {}, 8);

    await vi.waitFor(() => {
      expect(state.conceptStates?.get(8)).toBe("known");
    });
    expect(sent).toEqual([{ type: "panel:setConcept", conceptId: 8, state: "known" }]);
  });
});
