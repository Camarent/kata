import { describe, expect, it, vi } from "vitest";
import type { GraphConceptOut, GraphPageOut } from "../src/coreClient";
import type { MiniQuestion } from "../src/coreClientTypes";
import { renderGraphView, type GraphListActions, type GraphViewData } from "../src/ui/panel/graphView";
import type { PanelHandlers } from "../src/types";
import type { PanelState } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelMessage } from "../src/messages";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import type { TokenStore } from "../src/tokenStore";
import { buildPanelHandlers, panelSend } from "../src/sidepanelHandlers";
import { queryDeep } from "./helpers/shadow";

function concept(id: number, name: string): GraphConceptOut {
  return { id, name, trust: "high", points: [], contexts: [], edges: [] };
}

const NEW_ONE = concept(1, "New one");
const NEW_TWO = concept(2, "New two");
const LEARNING = concept(3, "Learning one");
const KNOWN = concept(4, "Known one");

/** Learn the N new and Add to list talk to a list picker; this fake records each pick's concept ids. */
function recordingActions(): { actions: GraphListActions; picks: number[][] } {
  const picks: number[][] = [];
  return {
    picks,
    actions: {
      pickList: (_body, conceptIds) => {
        picks.push(conceptIds);
      },
    },
  };
}

function pageOf(
  concepts: GraphConceptOut[],
  states: ReadonlyMap<number, string>,
  listActions?: GraphListActions,
): GraphViewData {
  return { topics: [], concepts, points: [], mentions: [], conceptStates: states, listActions };
}

function rowNamed(root: HTMLElement, name: string): HTMLElement | undefined {
  return Array.from(root.querySelectorAll<HTMLElement>("li.graph-concept")).find(
    (row) => row.querySelector(".nm")?.textContent === name,
  );
}

const MIXED_STATES = new Map([
  [3, "learning"],
  [4, "known"],
]);

describe("This page counts line", () => {
  it("reads the concept total and each state count above the rows", () => {
    const { actions } = recordingActions();
    const root = renderGraphView(pageOf([NEW_ONE, NEW_TWO, LEARNING, KNOWN], MIXED_STATES, actions));
    expect(root.querySelector(".graph-counts")?.textContent).toBe("4 concepts: 2 new, 1 learning, 1 known");
  });
});

describe("This page row Add to list", () => {
  it("sends the row's own concept id to the list picker", () => {
    const { actions, picks } = recordingActions();
    const root = renderGraphView(pageOf([NEW_ONE, LEARNING], MIXED_STATES, actions));
    const row = rowNamed(root, "Learning one");
    row?.querySelector<HTMLButtonElement>(".graph-add-list")?.click();
    expect(picks).toEqual([[3]]);
  });
});

describe("This page Learn the N new", () => {
  it("opens the picker with every New concept id", () => {
    const { actions, picks } = recordingActions();
    const root = renderGraphView(pageOf([NEW_ONE, NEW_TWO, LEARNING], MIXED_STATES, actions));
    const learn = root.querySelector<HTMLButtonElement>(".graph-learn");
    expect(learn?.textContent).toBe("Learn the 2 new");
    learn?.click();
    expect(picks).toEqual([[1, 2]]);
  });

  it("is absent when no concept is New", () => {
    const { actions } = recordingActions();
    const root = renderGraphView(pageOf([LEARNING, KNOWN], MIXED_STATES, actions));
    expect(root.querySelector(".graph-learn")).toBeNull();
  });

  it("names the list and the Goals course after the add", async () => {
    const actions: GraphListActions = {
      pickList: (_body, _ids, _close, onAdded) => onAdded("Reading list"),
    };
    const root = renderGraphView(pageOf([NEW_ONE, NEW_TWO], new Map(), actions));
    root.querySelector<HTMLButtonElement>(".graph-learn")?.click();
    for (let step = 0; step < 4; step++) await Promise.resolve();
    expect(root.querySelector(".graph-added")?.textContent).toBe(
      "Added 2 concepts to Reading list. The course is made under Goals.",
    );
  });
});

describe("This page exam mode", () => {
  it("shows no counts line, Add to list or Learn button without list actions", () => {
    const root = renderGraphView(pageOf([NEW_ONE, LEARNING], MIXED_STATES));
    expect(root.querySelector(".graph-counts")).toBeNull();
    expect(root.querySelector(".graph-add-list")).toBeNull();
    expect(root.querySelector(".graph-learn")).toBeNull();
  });

  it("shows no counts line, Add to list or Learn on a loaded graph in exam mode", () => {
    const { actions } = recordingActions();
    const handlers = {
      onScan: vi.fn(),
      onScanQuiz: vi.fn(),
      pickList: actions.pickList,
    } as unknown as PanelHandlers;
    const tab = renderScanTab(
      { session: { baseUrl: "http://localhost:8000" }, status: { kind: "idle" }, examMode: true, graph: PAGE_GRAPH },
      handlers,
    );
    expect(tab.querySelector(".graph-concept")).not.toBeNull();
    expect(tab.querySelector(".graph-counts")).toBeNull();
    expect(tab.querySelector(".graph-add-list")).toBeNull();
    expect(tab.querySelector(".graph-learn")).toBeNull();
  });
});

describe("This page Quiz me", () => {
  const handlers = { onScan: vi.fn(), onScanQuiz: vi.fn() } as unknown as PanelHandlers;

  function stateWith(extra: Partial<PanelState>): PanelState {
    return { session: { baseUrl: "http://localhost:8000" }, status: { kind: "idle" }, ...extra };
  }

  it("is shown on This page and enabled while the server is up", () => {
    const tab = renderScanTab(stateWith({ link: { serverUp: true, unsynced: 0 } }), handlers);
    expect(tab.querySelector<HTMLButtonElement>(".scan-quiz")?.disabled).toBe(false);
  });

  it("is disabled while the server is down", () => {
    const tab = renderScanTab(stateWith({ link: { serverUp: false, unsynced: 0 } }), handlers);
    expect(tab.querySelector<HTMLButtonElement>(".scan-quiz")?.disabled).toBe(true);
  });

  it("is absent in exam mode", () => {
    const tab = renderScanTab(stateWith({ examMode: true }), handlers);
    expect(tab.querySelector(".scan-quiz")).toBeNull();
  });
});

const PAGE_URL = "https://example.test/page";

/** A loaded page graph with one New concept, as the background's scan page read stores it. */
const PAGE_GRAPH: GraphPageOut = {
  page_key: "key-1",
  concepts: [{ id: 1, name: "New one", trust: "high" }],
  contexts: [],
  mentions: [],
  points: [],
};

const miniQuestion = (id: number): MiniQuestion => ({
  id,
  question: `Question ${id}?`,
  choices: ["a", "b", "c"],
  source_url: "https://example.test/ref",
  tier: 1,
  licence: "CC-BY",
});

/** Waits for the pending panel replies and picker loads to settle (one macrotask; real timers only). */
async function flush(): Promise<void> {
  await new Promise<void>((done) => {
    setTimeout(done, 0);
  });
}

/**
 * Panel handlers over a fake runtime. Each message type answers from its own queue of replies,
 * shifted in send order; an empty queue answers ok with no data.
 */
function panelHarness(replies: Record<string, unknown[]>) {
  const sendMessage = vi.fn((message: PanelMessage) => {
    const queue = replies[message.type] ?? [];
    return Promise.resolve(queue.shift() ?? { ok: true, data: [] });
  });
  const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
  const state: PanelState = {
    session: { baseUrl: "http://localhost:8000" },
    status: { kind: "idle" },
    link: { serverUp: true, unsynced: 0 },
    graph: PAGE_GRAPH,
  };
  const draw = vi.fn();
  // The quiz and picker paths never read the token store or the exam mode wiring; the fakes only satisfy buildPanelHandlers.
  const handlers = buildPanelHandlers({
    api,
    state,
    tokens: {} as unknown as TokenStore,
    draw,
    send: <T>(message: PanelMessage) => panelSend<T>(api, message),
    examMode: {
      handlers: {},
      loadExamMode: () => Promise.resolve(),
      endInFlight: () => false,
    } as unknown as ExamModeWiring,
  });
  return { sendMessage, state, draw, handlers };
}

const SCAN_PAGE_REPLY = { ok: true, data: { pageKey: "key-1", url: PAGE_URL, title: "Page", text: "page text" } };

describe("This page Quiz me run", () => {
  it("clicking Quiz me sends panel:miniQuiz with the page scope and draws the run instead of the rows", async () => {
    const { sendMessage, state, handlers } = panelHarness({
      "panel:scanPage": [SCAN_PAGE_REPLY],
      "panel:miniQuiz": [{ ok: true, data: [miniQuestion(1)] }],
    });

    const tab = renderScanTab(state, handlers);
    tab.querySelector<HTMLButtonElement>(".scan-quiz")?.click();
    await flush();

    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:miniQuiz",
      scope: { kind: "page", pageUrl: PAGE_URL },
    });
    expect(state.reviewQuiz?.status).toBe("ready");
    expect(state.reviewQuiz?.scope).toEqual({ kind: "page", pageUrl: PAGE_URL });
    const redrawn = renderScanTab(state, handlers);
    expect(redrawn.querySelector(".quiz-run")).not.toBeNull();
    expect(redrawn.querySelector(".graph-concept")).toBeNull();
  });

  it("Retry after a failed load keeps the page scope", async () => {
    const { sendMessage, state, handlers } = panelHarness({
      "panel:scanPage": [SCAN_PAGE_REPLY],
      "panel:miniQuiz": [
        { ok: false, error: "down" },
        { ok: true, data: [miniQuestion(2)] },
      ],
    });

    const tab = renderScanTab(state, handlers);
    tab.querySelector<HTMLButtonElement>(".scan-quiz")?.click();
    await flush();
    expect(state.reviewQuiz?.status).toBe("error");
    expect(state.reviewQuiz?.scope).toEqual({ kind: "page", pageUrl: PAGE_URL });

    handlers.quizRun?.onRetry();
    await flush();

    const quizCalls = sendMessage.mock.calls.filter(([message]) => message.type === "panel:miniQuiz");
    expect(quizCalls).toHaveLength(2);
    expect(quizCalls[1]?.[0]).toEqual({
      type: "panel:miniQuiz",
      scope: { kind: "page", pageUrl: PAGE_URL },
    });
    expect(state.reviewQuiz?.status).toBe("ready");
  });

  it("Stop clears the run and the rows return", async () => {
    const { state, handlers } = panelHarness({
      "panel:scanPage": [SCAN_PAGE_REPLY],
      "panel:miniQuiz": [{ ok: true, data: [miniQuestion(1)] }],
    });

    const tab = renderScanTab(state, handlers);
    tab.querySelector<HTMLButtonElement>(".scan-quiz")?.click();
    await flush();
    expect(renderScanTab(state, handlers).querySelector(".quiz-run")).not.toBeNull();

    handlers.quizRun?.onStop();

    expect(state.reviewQuiz).toBeNull();
    const redrawn = renderScanTab(state, handlers);
    expect(redrawn.querySelector(".quiz-run")).toBeNull();
    expect(redrawn.querySelector(".graph-concept")).not.toBeNull();
  });

  it("shows the error banner without a retryable run when the open page read fails", async () => {
    const { sendMessage, state, handlers } = panelHarness({
      "panel:scanPage": [{ ok: false, error: "no page" }],
      "panel:miniQuiz": [{ ok: true, data: [miniQuestion(1)] }],
    });

    const tab = renderScanTab(state, handlers);
    tab.querySelector<HTMLButtonElement>(".scan-quiz")?.click();
    await flush();

    expect(sendMessage.mock.calls.map(([message]) => message.type)).not.toContain("panel:miniQuiz");
    expect(state.reviewQuiz).toBeFalsy();
    expect(state.status).toEqual({ kind: "error", reason: "failed" });
    const redrawn = renderScanTab(state, handlers);
    expect(redrawn.querySelector(".quiz-run")).toBeNull();
    expect(redrawn.querySelector(".graph-concept")).not.toBeNull();
  });
});

describe("This page list picker add", () => {
  /** Handlers whose list picker answers panel:lists with one list and panel:addToList with `addReply`. */
  function listPickerHarness(addReply: unknown) {
    const { sendMessage, state, handlers } = panelHarness({});
    vi.mocked(sendMessage).mockImplementation((message: PanelMessage) => {
      if (message.type === "panel:lists") {
        return Promise.resolve({ ok: true, data: [{ id: 1, item_count: 2, name: "Reading list" }] });
      }
      if (message.type === "panel:addToList") return Promise.resolve(addReply);
      return Promise.resolve({ ok: true, data: [] });
    });
    return { sendMessage, state, handlers };
  }

  /** Clicks the row's or Learn button's picker through to the Add button of the one listed row. */
  async function pickReadingList(root: HTMLElement): Promise<void> {
    await flush();
    queryDeep<HTMLInputElement>(root, ".list-row input")?.click();
    await flush();
    queryDeep<HTMLButtonElement>(root, ".list-picker-add")?.click();
    await flush();
  }

  it("Add to list sends panel:addToList with the row's concept id through the real picker", async () => {
    const { sendMessage, handlers } = listPickerHarness({ ok: true });
    const pickList = handlers.pickList;
    if (pickList === undefined) throw new Error("pickList is not built");
    const root = renderGraphView(pageOf([NEW_ONE, LEARNING], MIXED_STATES, { pickList }));

    rowNamed(root, "Learning one")?.querySelector<HTMLButtonElement>(".graph-add-list")?.click();
    await pickReadingList(root);

    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:addToList",
      listName: "Reading list",
      conceptIds: [3],
    });
  });

  it("Learn the N new shows the add line only on an ok reply", async () => {
    const { sendMessage, handlers } = listPickerHarness({ ok: true });
    const pickList = handlers.pickList;
    if (pickList === undefined) throw new Error("pickList is not built");
    const root = renderGraphView(pageOf([NEW_ONE, NEW_TWO], new Map(), { pickList }));

    root.querySelector<HTMLButtonElement>(".graph-learn")?.click();
    await pickReadingList(root);
    for (let step = 0; step < 4; step++) await Promise.resolve();

    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:addToList",
      listName: "Reading list",
      conceptIds: [1, 2],
    });
    expect(root.querySelector(".graph-added")?.textContent).toBe(
      "Added 2 concepts to Reading list. The course is made under Goals.",
    );
  });

  it("a refused add sends panel:addToList but shows no add line", async () => {
    const { sendMessage, handlers } = listPickerHarness({ ok: false, error: "down" });
    const pickList = handlers.pickList;
    if (pickList === undefined) throw new Error("pickList is not built");
    const root = renderGraphView(pageOf([NEW_ONE, NEW_TWO], new Map(), { pickList }));

    root.querySelector<HTMLButtonElement>(".graph-learn")?.click();
    await pickReadingList(root);
    for (let step = 0; step < 4; step++) await Promise.resolve();

    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:addToList",
      listName: "Reading list",
      conceptIds: [1, 2],
    });
    expect(root.querySelector(".graph-added")).toBeNull();
  });
});
