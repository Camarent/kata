import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import type { MatchQuestion, MergeReason } from "../src/coreClientTypes";
import { bootPanel, type PanelChromeLike } from "../src/sidepanelBoot";
import { buildMatchHandlers } from "../src/sidepanelMatch";
import type { PanelState } from "../src/sidepanelState";
import { renderScanTab } from "../src/sidepanelViews";
import type { PanelHandlers } from "../src/types";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import type { StorageArea } from "../src/tokenStore";
import { fakeCoreFetch } from "./helpers/coreMocks";
import { fakePathHandlers } from "./helpers/pathHandlersFake";

const BASE = "http://127.0.0.1:8080";
const OTHER_BASE = "http://127.0.0.1:9090";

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

/** A storage area that keeps its values in memory. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea {
  const items = new Map<string, unknown>(Object.entries(initial));
  return {
    get: async (key) => (items.has(key) ? { [key]: items.get(key) } : {}),
    set: async (values) => {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    remove: async (key) => {
      items.delete(key);
    },
  };
}

/** A core client whose open questions are `questions`, and whose merges of a concept are `merges(conceptId)`; `requested` lists each concept the merge route was asked for. */
function coreWith(
  questions: readonly MatchQuestion[],
  merges: (conceptId: number) => Response | MergeReason[],
) {
  const requested: number[] = [];
  const fetchImpl = fakeCoreFetch({
    "GET /v1/graph/match/questions": () => [...questions],
    "GET /v1/graph/concepts/{concept_id}/merges": (req) => {
      const conceptId = Number(req.url.pathname.split("/")[4]);
      requested.push(conceptId);
      return merges(conceptId);
    },
  });
  return {
    client: new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl }),
    requested,
  };
}

/** Handlers over one state and one storage area; a fresh panel state each call, the way a reopened panel starts. */
function panelOver(
  area: StorageArea,
  client: CoreClient | null,
  baseUrl = BASE,
) {
  const state: PanelState = { session: { baseUrl }, status: { kind: "idle" } };
  const draw = vi.fn();
  const handlers = buildMatchHandlers({
    state,
    draw,
    notice: vi.fn(),
    client: () => client,
    userMessage: () => "refused",
    area,
  });
  return { state, draw, handlers };
}

/** Panel roots mounted by bootPanelOver; the describe's afterEach removes them. */
const mounted: HTMLElement[] = [];

/** A panel booted over `area`: signed in with a stored session and OIDC tokens when `signedIn`; returns the URLs the page requested. */
async function bootPanelOver(signedIn: boolean): Promise<string[]> {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input instanceof Request ? input.url : input));
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  const items = signedIn
    ? {
        "kata.session": { baseUrl: BASE },
        "kata.oidc": {
          accessToken: "acc",
          refreshToken: "ref",
          expiresAt: Date.now() + 3600_000,
        },
      }
    : {};
  const api = {
    runtime: { sendMessage: vi.fn(async () => ({ ok: true })) },
    storage: { local: memoryArea(items) },
    permissions: {
      request: vi.fn(async () => true),
      remove: vi.fn(async () => true),
      onRemoved: { addListener: vi.fn() },
    },
  } as unknown as PanelChromeLike;
  const root = document.createElement("main");
  document.body.append(root);
  mounted.push(root);
  await bootPanel(root, api);
  return requests;
}

describe("panel open loads the match rows", () => {
  afterEach(() => {
    for (const root of mounted.splice(0)) root.remove();
    vi.unstubAllGlobals();
  });

  it("requests the open match questions when the panel opens signed in", async () => {
    const requests = await bootPanelOver(true);
    await vi.waitFor(() =>
      expect(
        requests.some((url) => url.endsWith("/v1/graph/match/questions")),
      ).toBe(true),
    );
  });

  it("requests no match questions when the panel opens signed out", async () => {
    const requests = await bootPanelOver(false);
    expect(
      requests.some((url) => url.endsWith("/v1/graph/match/questions")),
    ).toBe(false);
  });
});

describe("match rows on reopen", () => {
  it("loads the merge row of a remembered concept when no question is open", async () => {
    const area = memoryArea();
    const first = coreWith([QUESTION], () => [MERGE]);
    await panelOver(area, first.client).handlers.loadMatchQuestions();

    const reopened = coreWith([], () => [MERGE]);
    const panel = panelOver(area, reopened.client);
    await panel.handlers.loadMatchQuestions();

    expect(panel.state.mergeReasons).toEqual([MERGE]);
  });

  it("forgets a concept once its merge is undone", async () => {
    const area = memoryArea();
    const first = coreWith([QUESTION], () => [{ ...MERGE, undone: true }]);
    await panelOver(area, first.client).handlers.loadMatchQuestions();

    const reopened = coreWith([], () => [{ ...MERGE, undone: true }]);
    const panel = panelOver(area, reopened.client);
    await panel.handlers.loadMatchQuestions();

    expect(reopened.requested).toEqual([]);
    expect(panel.state.mergeReasons).toEqual([]);
  });

  it("keeps a concept whose merge call failed, so its row comes back", async () => {
    const area = memoryArea();
    const first = coreWith(
      [QUESTION],
      () => new Response(null, { status: 404 }),
    );
    await panelOver(area, first.client).handlers.loadMatchQuestions();

    const reopened = coreWith([], () => [MERGE]);
    const panel = panelOver(area, reopened.client);
    await panel.handlers.loadMatchQuestions();

    expect(reopened.requested).toEqual([10]);
    expect(panel.state.mergeReasons).toEqual([MERGE]);
  });

  it("remembers only the newest 50 concepts", async () => {
    const area = memoryArea();
    const questions = Array.from({ length: 60 }, (_, index): MatchQuestion => ({
      ...QUESTION,
      id: index + 1,
      from_concept_id: index + 1,
    }));
    const first = coreWith(questions, (conceptId) => [
      { ...MERGE, id: conceptId, canonical_id: conceptId },
    ]);
    await panelOver(area, first.client).handlers.loadMatchQuestions();

    const reopened = coreWith([], () => []);
    await panelOver(area, reopened.client).handlers.loadMatchQuestions();

    const expected = Array.from({ length: 50 }, (_, index) => index + 11);
    expect([...reopened.requested].sort((a, b) => a - b)).toEqual(expected);
  });

  it("keeps a re-seen concept over older remembered ones when the cap applies", async () => {
    const area = memoryArea({
      matchRememberedConcepts: {
        server: BASE,
        ids: Array.from({ length: 50 }, (_, index) => index + 1),
      },
    });
    const questions = [
      { ...QUESTION, id: 1, from_concept_id: 1 },
      { ...QUESTION, id: 2, from_concept_id: 51 },
    ];
    const core = coreWith(questions, (conceptId) => [
      { ...MERGE, id: conceptId, canonical_id: conceptId },
    ]);
    await panelOver(area, core.client).handlers.loadMatchQuestions();

    const stored = (await area.get("matchRememberedConcepts"))
      .matchRememberedConcepts as { server: string; ids: number[] };
    expect(stored.ids).toHaveLength(50);
    expect(stored.ids).toContain(1);
    expect(stored.ids).toContain(51);
    expect(stored.ids).not.toContain(2);
  });

  it("ignores the remembered ids that are not integers", async () => {
    const area = memoryArea();
    await area.set({
      matchRememberedConcepts: { server: BASE, ids: [10, "x", 1.5] },
    });

    const panel = coreWith([], () => [MERGE]);
    await panelOver(area, panel.client).handlers.loadMatchQuestions();

    expect(panel.requested).toEqual([10]);
  });

  it("ignores the remembered concepts of another server", async () => {
    const area = memoryArea();
    const first = coreWith([QUESTION], () => [MERGE]);
    await panelOver(area, first.client).handlers.loadMatchQuestions();

    const other = coreWith([], () => [MERGE]);
    const panel = panelOver(area, other.client, OTHER_BASE);
    await panel.handlers.loadMatchQuestions();

    expect(other.requested).toEqual([]);
    expect(panel.state.mergeReasons).toEqual([]);
  });

  it("still loads the open question's merges when the storage area fails", async () => {
    const broken: StorageArea = {
      get: () => Promise.reject(new Error("storage down")),
      set: () => Promise.reject(new Error("storage down")),
      remove: () => Promise.resolve(),
    };
    const core = coreWith([QUESTION], () => [MERGE]);
    const panel = panelOver(broken, core.client);
    await panel.handlers.loadMatchQuestions();

    expect(panel.state.mergeReasons).toEqual([MERGE]);
  });

  it("does nothing when signed out", async () => {
    const panel = panelOver(memoryArea(), null);
    await panel.handlers.loadMatchQuestions();

    expect(panel.draw).not.toHaveBeenCalled();
    expect(panel.state.mergeReasons).toBeUndefined();
  });
});

/** Handlers the Scan tab render calls; the match block only reads onUndoMerge, the rest are never called here. */
function scanTabHandlers(): PanelHandlers {
  return {
    onTab: vi.fn(),
    dailyApi: fakeDailyApi(),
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
    ...fakePathHandlers(),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(),
    onUndoMerge: vi.fn(async () => {}),
  };
}

describe("match rows in exam mode", () => {
  it("hides the merge rows on the scan tab while exam mode is on", () => {
    const state: PanelState = {
      session: { baseUrl: BASE },
      status: { kind: "idle" },
      mergeReasons: [MERGE],
      examMode: true,
    };
    expect(
      renderScanTab(state, scanTabHandlers()).querySelector(".merge-reason"),
    ).toBeNull();
  });

  it("hides the merge rows on the scan tab when the exam read failed", () => {
    const state: PanelState = {
      session: { baseUrl: BASE },
      status: { kind: "idle" },
      mergeReasons: [MERGE],
      examReadFailed: true,
    };
    expect(
      renderScanTab(state, scanTabHandlers()).querySelector(".merge-reason"),
    ).toBeNull();
  });

  it("shows the merge rows on the scan tab when exam mode is off", () => {
    const state: PanelState = {
      session: { baseUrl: BASE },
      status: { kind: "idle" },
      mergeReasons: [MERGE],
      examMode: false,
    };
    expect(
      renderScanTab(state, scanTabHandlers()).querySelector(".merge-reason"),
    ).not.toBeNull();
  });
});
