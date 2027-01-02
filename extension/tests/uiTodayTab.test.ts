import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  renderPanel,
  type PanelHandlers,
  type PanelState,
} from "../src/sidepanel";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { fakePathHandlers } from "./helpers/pathHandlersFake";
import { buildPanelHandlers, panelSend } from "../src/sidepanelHandlers";
import { bootPanel, type PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import type { TokenStore } from "../src/tokenStore";
import type { PanelMessage, PanelReply } from "../src/messages";
import type { GraphPageOut } from "../src/coreClientGraph";
import type { ConceptScanResult } from "../src/conceptScan";
import type { TracksTabProps } from "../src/ui/panel/tracksTab";
import { studyMessage } from "../src/ui/userMessage";
import {
  FIRST_RUN_COPY,
  PACE_COPY,
  SCAN_RESULTS_TEXT,
  TODAY_COPY,
} from "../src/ui/strings";
import {
  completeFirstRunStep,
  FIRST_RUN_STEPS,
  loadFirstRun,
  skipFirstRun,
  startFirstRun,
} from "../src/firstRun";
import type { StorageArea } from "../src/tokenStore";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";
import type { HostPermissionsApi } from "../src/localModelPermission";
import { localModelHandlers } from "../src/sidepanelLocalModel";
import { scanHandlers } from "../src/sidepanelScan";
import type { RowsClient } from "../src/sidepanelRows";
import { trackHandlers } from "../src/sidepanelTracks";

/** The state of the last renderPanel call; the panel-start test reads it after bootPanel. */
const rendered = vi.hoisted(() => ({
  state: undefined as PanelState | undefined,
}));
vi.mock("../src/sidepanel", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/sidepanel")>();
  return {
    ...original,
    renderPanel: (
      root: HTMLElement,
      state: PanelState,
      handlers: PanelHandlers,
    ): void => {
      rendered.state = state;
      original.renderPanel(root, state, handlers);
    },
  };
});

const session = { baseUrl: "http://localhost:8000" };
const DUE_ITEMS = { items: [{}, {}, {}] };

/** Every panel handler as a spy; the Today tests read onTab and onReview only. */
function panelHandlers(): PanelHandlers {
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
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    onRetry: vi.fn(async () => {}),
    onShowQueue: vi.fn(),
    onCloseQueue: vi.fn(),
  };
}

/** A signed-in panel on the Today tab; extra fields are merged in. */
function today(extra: Partial<PanelState>): PanelState {
  return {
    session,
    status: { kind: "idle" },
    link: { serverUp: true, unsynced: 0 },
    tab: "today",
    ...extra,
  };
}

/** Draws the panel, then waits until the Preact-mounted tab bar is in place. */
async function drawPanel(
  root: HTMLElement,
  state: PanelState,
  handlers: PanelHandlers,
): Promise<void> {
  renderPanel(root, state, handlers);
  await vi.waitFor(() => expect(root.querySelector("wa-tab")).not.toBeNull());
}

/** Waits for the suggestion block of the Today tab, then returns its text and its button label (or null). */
async function suggestionOf(
  root: HTMLElement,
): Promise<{ text: string | null | undefined; button: string | null }> {
  await vi.waitFor(() =>
    expect(root.querySelector(".today-suggestion")).not.toBeNull(),
  );
  const block = root.querySelector(".today-suggestion");
  return {
    text: block?.querySelector("p")?.textContent,
    button: block?.querySelector("button")?.textContent ?? null,
  };
}

/** Panel handlers over a fake runtime that replies with reply; the state is the one the handlers change. */
function tabHarness(state: PanelState, reply: PanelReply) {
  const sendMessage = vi.fn((_message: PanelMessage) => Promise.resolve(reply));
  const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
  const handlers = buildPanelHandlers({
    api,
    state,
    tokens: {} as unknown as TokenStore,
    draw: vi.fn(),
    send: <T>(message: PanelMessage) => panelSend<T>(api, message),
    examMode: {
      handlers: {},
      loadExamMode: () => Promise.resolve(),
      endInFlight: () => false,
    } as unknown as ExamModeWiring,
  });
  return { sendMessage, handlers };
}

describe("Today tab: first tab, one suggestion", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("Today is the first tab and the panel still opens on This page", async () => {
    await drawPanel(root, today({ tab: undefined }), panelHandlers());
    const labels = [...root.querySelectorAll("wa-tab")].map(
      (tab) => tab.textContent,
    );
    expect(labels).toEqual([TODAY_COPY.tab, "This page", "Goals", "Library"]);
    expect(TODAY_COPY.tab).toBe("Today");
    const current = root.querySelector('wa-tab[aria-current="page"]');
    expect(current?.textContent).toBe(SCAN_RESULTS_TEXT.scan);
  });

  it("daily items due above 0 win: the count line shows and the Start button", async () => {
    await drawPanel(root, today({ today: { dailyDue: 3 } }), panelHandlers());
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Five minutes: 3 due.");
    expect(shown.button).toBe("Start");
  });

  it("with nothing due, a new concept on the open page shows and its button opens This page", async () => {
    const handlers = panelHandlers();
    const graph: GraphPageOut = {
      concepts: [{ id: 1, name: "Eigenvalue", trust: "core" }],
      contexts: [],
      mentions: [],
      page_key: "p",
      points: [],
    };
    await drawPanel(
      root,
      today({ today: { dailyDue: 0 }, graph, conceptStates: new Map() }),
      handlers,
    );
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("1 new concept on this page.");
    expect(shown.button).toBe(SCAN_RESULTS_TEXT.scan);
    root.querySelector<HTMLElement>(".today-action")?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("scan");
  });

  it("with nothing due and no new concept, loaded empty tracks show and their button opens Goals", async () => {
    const handlers = panelHandlers();
    const tracks: TracksTabProps = { state: "empty", rows: [], sort: "name" };
    await drawPanel(root, today({ today: {}, tracks }), handlers);
    const shown = await suggestionOf(root);
    expect(shown.text).toBe(TODAY_COPY.noGoals);
    expect(shown.button).toBe(SCAN_RESULTS_TEXT.tracks);
    root.querySelector<HTMLElement>(".today-action")?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("tracks");
  });

  it("a read next step names the goal and concept, and its button opens This page", async () => {
    const handlers = panelHandlers();
    const nextStep = {
      kind: "read" as const,
      goal_name: "Algebra",
      concept_id: 2,
      concept_name: "Eigenvalue",
    };
    await drawPanel(
      root,
      today({ today: { dailyDue: 0, nextStep } }),
      handlers,
    );
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Next step: read Eigenvalue for Algebra.");
    expect(shown.button).toBe(SCAN_RESULTS_TEXT.scan);
    root.querySelector<HTMLElement>(".today-action")?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("scan");
  });

  it("an add_source next step names the goal, comes before no goals, and its button opens Goals", async () => {
    const handlers = panelHandlers();
    const nextStep = {
      kind: "add_source" as const,
      goal_name: "Algebra",
      concept_id: null,
      concept_name: null,
    };
    const tracks: TracksTabProps = { state: "empty", rows: [], sort: "name" };
    await drawPanel(
      root,
      today({ today: { dailyDue: 0, nextStep }, tracks }),
      handlers,
    );
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Next step: add a source to Algebra.");
    expect(shown.button).toBe(SCAN_RESULTS_TEXT.tracks);
    root.querySelector<HTMLElement>(".today-action")?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("tracks");
  });

  it("a lesson next step names the lesson title and the goal", async () => {
    const handlers = panelHandlers();
    const nextStep = {
      kind: "lesson" as const,
      goal_name: "Algebra",
      concept_id: null,
      concept_name: null,
      course_id: 7,
      lesson_id: 11,
      lesson_title: "Eigenvalues",
    };
    await drawPanel(root, today({ today: { dailyDue: 0, nextStep } }), handlers);
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Next step: lesson Eigenvalues for Algebra.");
    expect(shown.button).toBe(TODAY_COPY.openPath);
  });

  it("the lesson step button opens the course path in Goals and sends panel:path only", async () => {
    const nextStep = {
      kind: "lesson" as const,
      goal_name: "Algebra",
      concept_id: null,
      concept_name: null,
      course_id: 7,
      lesson_id: 11,
      lesson_title: "Eigenvalues",
    };
    const state = today({ today: { dailyDue: 0, nextStep } });
    const { sendMessage, handlers } = tabHarness(state, {
      ok: true,
      data: { course_id: 7, publish_state: "ready", lessons: [] },
    });
    await drawPanel(root, state, handlers);
    root.querySelector<HTMLElement>(".today-action")?.click();
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({ type: "panel:path", courseId: 7 }),
    );
    const types = sendMessage.mock.calls.map((call) => call[0].type);
    expect(types).not.toContain("panel:openLesson");
    expect(state.tab).toBe("tracks");
    expect(state.coursePath).toEqual(expect.objectContaining({ courseId: 7 }));
  });

  it("the lesson step button clears a track screen that was open in Goals", async () => {
    const nextStep = {
      kind: "lesson" as const,
      goal_name: "Algebra",
      concept_id: null,
      concept_name: null,
      course_id: 7,
      lesson_id: 11,
      lesson_title: "Eigenvalues",
    };
    const state = today({
      today: { dailyDue: 0, nextStep },
      trackScreen: { kind: "detail", trackId: 3 },
    });
    const { handlers } = tabHarness(state, {
      ok: true,
      data: { course_id: 7, publish_state: "ready", lessons: [] },
    });
    await drawPanel(root, state, handlers);
    root.querySelector<HTMLElement>(".today-action")?.click();
    await vi.waitFor(() => expect(state.coursePath).toEqual(expect.objectContaining({ courseId: 7 })));
    expect(state.trackScreen).toBeNull();
  });

  it("due daily items win over a next step", async () => {
    const nextStep = {
      kind: "add_source" as const,
      goal_name: "Algebra",
      concept_id: null,
      concept_name: null,
    };
    await drawPanel(
      root,
      today({ today: { dailyDue: 3, nextStep } }),
      panelHandlers(),
    );
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Five minutes: 3 due.");
  });

  it("when no rule applies the rest line shows with no button", async () => {
    const tracks: TracksTabProps = {
      state: "ready",
      rows: [
        {
          id: 1,
          name: "Track",
          progress: "0/1",
          progressPercent: 0,
          velocity: "-",
          tooSlow: false,
        },
      ],
      sort: "name",
    };
    await drawPanel(root, today({ today: {}, tracks }), panelHandlers());
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Nothing is due today. Rest.");
    expect(shown.button).toBeNull();
  });

  it("a failed daily read shows its error text and the next rule still applies", async () => {
    const tracks: TracksTabProps = { state: "empty", rows: [], sort: "name" };
    await drawPanel(
      root,
      today({ today: { dailyError: "Daily is down" }, tracks }),
      panelHandlers(),
    );
    const shown = await suggestionOf(root);
    expect(root.querySelector(".status")?.textContent).toBe("Daily is down");
    expect(shown.text).toBe(TODAY_COPY.noGoals);
  });

  it("exam mode on shows no suggestion", async () => {
    await drawPanel(
      root,
      today({ examMode: true, today: { dailyDue: 3 } }),
      panelHandlers(),
    );
    await vi.waitFor(() => expect(root.querySelector("wa-tab")).not.toBeNull());
    expect(root.querySelector(".today-suggestion")).toBeNull();
  });

  it("a failed exam-mode read shows no suggestion", async () => {
    await drawPanel(
      root,
      today({ examReadFailed: true, today: { dailyDue: 3 } }),
      panelHandlers(),
    );
    await vi.waitFor(() => expect(root.querySelector("wa-tab")).not.toBeNull());
    expect(root.querySelector(".today-suggestion")).toBeNull();
  });

  it("opening Today with exam mode on sends no panel:studyDaily", async () => {
    const state = today({ tab: "scan", examMode: true });
    const { sendMessage, handlers } = tabHarness(state, {
      ok: true,
      data: DUE_ITEMS,
    });
    await handlers.onTab("today");
    expect(
      sendMessage.mock.calls.some(
        (call) => call[0].type === "panel:studyDaily",
      ),
    ).toBe(false);
    expect(state.today).toEqual({});
  });

  it("opening Today with a failed exam-mode read sends no panel:studyDaily", async () => {
    const state = today({ tab: "scan", examReadFailed: true });
    const { sendMessage, handlers } = tabHarness(state, {
      ok: true,
      data: DUE_ITEMS,
    });
    await handlers.onTab("today");
    expect(
      sendMessage.mock.calls.some(
        (call) => call[0].type === "panel:studyDaily",
      ),
    ).toBe(false);
    expect(state.today).toEqual({});
  });

  it("opening Today with exam mode off reads the daily items and counts them", async () => {
    const state = today({ tab: "scan", examMode: false });
    const { sendMessage, handlers } = tabHarness(state, {
      ok: true,
      data: DUE_ITEMS,
    });
    await handlers.onTab("today");
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:studyDaily" });
    expect(state.today).toEqual({ dailyDue: 3 });
  });

  it("shows no suggestion while the daily read is still in flight", async () => {
    const tracks: TracksTabProps = { state: "loading", rows: [], sort: "name" };
    await drawPanel(root, today({ tracks }), panelHandlers());
    expect(root.querySelector(".today")).not.toBeNull();
    expect(root.querySelector(".today-suggestion")).toBeNull();
  });

  it("reopening Today drops the earlier daily result until the new read lands", async () => {
    const state = today({ tab: "scan", today: {} });
    const { sendMessage, handlers } = tabHarness(state, {
      ok: true,
      data: DUE_ITEMS,
    });
    let duringRead: PanelState["today"] = {};
    sendMessage.mockImplementation((message) => {
      if (message.type === "panel:studyDaily") duringRead = state.today;
      return Promise.resolve({ ok: true, data: DUE_ITEMS });
    });
    await handlers.onTab("today");
    expect(duringRead).toBeUndefined();
    expect(state.today).toEqual({ dailyDue: 3 });
  });

  it("a failed daily read keeps its error text in the tab state", async () => {
    const state = today({ tab: "scan" });
    const { handlers } = tabHarness(state, {
      ok: false,
      error: "Daily is down",
    });
    await handlers.onTab("today");
    expect(state.today).toEqual({
      dailyError: studyMessage(new Error("Daily is down")),
    });
  });
});

/** A goal due 31 days from today (UTC) with 90 concepts left at 5 a week: behind, 21 a week to make the date. */
function behindGoal(): {
  name: string;
  known: number;
  total: number;
  velocityPerWeek: number;
  deadline: string;
} {
  const deadline = new Date(Date.now() + 31 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return {
    name: "Algebra",
    known: 10,
    total: 100,
    velocityPerWeek: 5,
    deadline,
  };
}

/** Panel handlers built over a fake local storage area; returns the area so the tests read what was stored. */
function paceHarness(state: PanelState) {
  const items = new Map<string, unknown>();
  const area = {
    get: vi.fn((key: string) => Promise.resolve({ [key]: items.get(key) })),
    set: vi.fn((stored: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(stored)) items.set(key, value);
      return Promise.resolve();
    }),
    remove: vi.fn(() => Promise.resolve()),
  };
  const api = {
    runtime: { sendMessage: vi.fn() },
    storage: { local: area },
  } as unknown as PanelChromeLike;
  const handlers = buildPanelHandlers({
    api,
    state,
    tokens: {} as unknown as TokenStore,
    draw: vi.fn(),
    send: <T>(message: PanelMessage) => panelSend<T>(api, message),
    examMode: {
      handlers: {},
      loadExamMode: () => Promise.resolve(),
      endInFlight: () => false,
    } as unknown as ExamModeWiring,
  });
  return { area, handlers };
}

describe("Today tab: weekly pace card", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("a behind goal draws its weekly correction with Got it and Change date", async () => {
    const state = today({ today: { dailyDue: 0 }, paceGoals: [behindGoal()] });
    await drawPanel(root, state, panelHandlers());
    await vi.waitFor(() =>
      expect(root.querySelector(".today-pace")).not.toBeNull(),
    );
    const card = root.querySelector(".today-pace");
    expect(card?.querySelector("p")?.textContent).toBe(
      PACE_COPY.behind("Algebra", 21),
    );
    const labels = [...(card?.querySelectorAll("button") ?? [])].map(
      (button) => button.textContent,
    );
    expect(labels).toEqual([PACE_COPY.gotIt, PACE_COPY.changeDate]);
  });

  it("Change date opens the Goals tab", async () => {
    const handlers = panelHandlers();
    await drawPanel(
      root,
      today({ today: { dailyDue: 0 }, paceGoals: [behindGoal()] }),
      handlers,
    );
    await vi.waitFor(() =>
      expect(root.querySelector(".today-pace")).not.toBeNull(),
    );
    const changeDate = [
      ...root.querySelectorAll<HTMLElement>(".today-pace button"),
    ][1];
    changeDate?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("tracks");
  });

  it("exam mode on shows no pace card even with a behind goal", async () => {
    await drawPanel(
      root,
      today({ examMode: true, today: {}, paceGoals: [behindGoal()] }),
      panelHandlers(),
    );
    await vi.waitFor(() => expect(root.querySelector(".today")).not.toBeNull());
    expect(root.querySelector(".today-pace")).toBeNull();
  });

  it("Got it stores the dismissal time in local storage and hides the card", async () => {
    const state = today({ today: { dailyDue: 0 }, paceGoals: [behindGoal()] });
    const { area, handlers } = paceHarness(state);
    await drawPanel(root, state, handlers);
    await vi.waitFor(() =>
      expect(root.querySelector(".today-pace")).not.toBeNull(),
    );
    const before = Date.now();
    const gotIt = root.querySelector<HTMLElement>(".today-pace button");
    gotIt?.click();
    await vi.waitFor(() => expect(area.set).toHaveBeenCalledTimes(1));
    const stored = area.set.mock.calls[0]?.[0]["paceDismissedAt"];
    expect(typeof stored).toBe("number");
    expect(stored).toBeGreaterThanOrEqual(before);
    await vi.waitFor(() => expect(state.paceDismissedAt).toBe(stored));
    renderPanel(root, state, handlers);
    expect(root.querySelector(".today-pace")).toBeNull();
  });
});

/** An in-memory storage area for the first-run record; keys hold whatever was set. */
function memoryArea(): StorageArea {
  const data: Record<string, unknown> = {};
  return {
    get: (key: string) => Promise.resolve({ [key]: data[key] }),
    set: (items: Record<string, unknown>) => {
      Object.assign(data, items);
      return Promise.resolve();
    },
    remove: (key: string) => {
      delete data[key];
      return Promise.resolve();
    },
  };
}

/** A scanned page for the first-page fact: the panel holds its concepts. */
const GRAPH_PAGE: GraphPageOut = {
  page_key: "first-run-page",
  concepts: [{ id: 7, name: "Pregel", trust: "high" }],
  contexts: [],
  mentions: [],
  points: [],
};

/** Done state of each first-run step in the card, in step order. */
function firstRunDone(root: HTMLElement): boolean[] {
  return Array.from(root.querySelectorAll(".today-first-run li")).map(
    (li) => li.querySelector(".today-done") !== null,
  );
}

describe("Today tab: first-run card", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("shows the three steps with done marks, opens each step's place and Skip ends the run", async () => {
    const handlers = panelHandlers();
    const onFirstRunSkip = vi.fn();
    handlers.onFirstRunSkip = onFirstRunSkip;
    const firstRun = {
      steps: { goal: false, model: false, firstPage: true },
      skipped: false,
    };
    await drawPanel(
      root,
      today({ firstRun, modelReady: false, paceGoals: [] }),
      handlers,
    );
    const card = root.querySelector(".today-first-run");
    expect(card?.querySelectorAll("li")).toHaveLength(3);
    expect(card?.querySelector("h2")?.textContent).toBe(FIRST_RUN_COPY.title);
    expect(firstRunDone(root)).toEqual([false, false, true]);
    const buttons = [...(card?.querySelectorAll("button") ?? [])];
    buttons.find((b) => b.textContent === FIRST_RUN_COPY.openGoal)?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("tracks");
    buttons.find((b) => b.textContent === FIRST_RUN_COPY.skip)?.click();
    expect(onFirstRunSkip).toHaveBeenCalledTimes(1);
  });

  it("the model step opens the Models settings page and the first-page step opens This page", async () => {
    const handlers = panelHandlers();
    handlers.onOpenSettingsPage = vi.fn();
    const firstRun = {
      steps: { goal: true, model: false, firstPage: false },
      skipped: false,
    };
    await drawPanel(root, today({ firstRun, modelReady: false }), handlers);
    const buttons = [
      ...(root.querySelector(".today-first-run")?.querySelectorAll("button") ??
        []),
    ];
    buttons.find((b) => b.textContent === FIRST_RUN_COPY.openModel)?.click();
    expect(handlers.onOpenSettingsPage).toHaveBeenCalledWith("models");
    buttons
      .find((b) => b.textContent === FIRST_RUN_COPY.openFirstPage)
      ?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("scan");
  });

  it("a step whose fact already holds shows Done: model from a saved model, goal from a dated goal, first page from a scanned concept", async () => {
    const none = {
      steps: { goal: false, model: false, firstPage: false },
      skipped: false,
    };
    const cases: [Partial<PanelState>, boolean[]][] = [
      [{ modelReady: true }, [false, true, false]],
      [{ paceGoals: [behindGoal()] }, [true, false, false]],
      [{ graph: GRAPH_PAGE }, [false, false, true]],
    ];
    for (const [extra, done] of cases) {
      await drawPanel(
        root,
        today({ firstRun: none, modelReady: false, ...extra }),
        panelHandlers(),
      );
      expect(firstRunDone(root)).toEqual(done);
    }
  });

  it("a finished run and a skipped run show no card, also when the record is read again", async () => {
    const area = memoryArea();
    await startFirstRun(area, 0);
    for (const step of FIRST_RUN_STEPS) await completeFirstRunStep(area, step);
    const finished = await loadFirstRun(area);
    renderPanel(
      root,
      today({ firstRun: finished, modelReady: false }),
      panelHandlers(),
    );
    expect(root.querySelector(".today-first-run")).toBeNull();

    const skippedArea = memoryArea();
    await startFirstRun(skippedArea, 0);
    await skipFirstRun(skippedArea);
    const skipped = await loadFirstRun(skippedArea);
    renderPanel(root, today({ firstRun: skipped }), panelHandlers());
    expect(root.querySelector(".today-first-run")).toBeNull();
  });

  it("sign-in starts the first run and opens Today with no tracks; with tracks the tab stays", async () => {
    for (const items of [[], [{ id: 1 }]]) {
      const area = memoryArea();
      const state = today({ tab: "scan", session: null });
      const sendMessage = vi.fn((message: PanelMessage) => {
        if (message.type === "panel:tracks")
          return Promise.resolve({ ok: true, data: { items } });
        return Promise.resolve({ ok: true, data: [] });
      });
      const api = {
        runtime: { sendMessage },
        permissions: {
          request: vi.fn(() => Promise.resolve(true)),
          remove: vi.fn(),
          contains: vi.fn(),
          onRemoved: { addListener: vi.fn() },
        },
        storage: { local: area },
      } as unknown as PanelChromeLike;
      const handlers = buildPanelHandlers({
        api,
        state,
        tokens: {
          loadSession: () => Promise.resolve(session),
        } as unknown as TokenStore,
        draw: vi.fn(),
        send: <T>(message: PanelMessage) => panelSend<T>(api, message),
        examMode: {
          handlers: {},
          loadExamMode: () => Promise.resolve(),
          endInFlight: () => false,
        } as unknown as ExamModeWiring,
      });
      await handlers.onSignIn({ baseUrl: session.baseUrl });
      expect(state.tab).toBe(items.length === 0 ? "today" : "scan");
      if (items.length > 0) expect(state.firstRun ?? null).toBeNull();
      else
        expect(state.firstRun).toEqual({
          steps: { goal: false, model: false, firstPage: false },
          skipped: false,
        });
    }
  });

  it("a failed sign-in starts no first run and keeps the tab and the stored record", async () => {
    const area = memoryArea();
    const seeded = await startFirstRun(area, 0);
    const state = today({ tab: "scan", session: null });
    const sendMessage = vi.fn(() =>
      Promise.resolve({ ok: false, error: "core offline" }),
    );
    const api = {
      runtime: { sendMessage },
      permissions: {
        request: vi.fn(() => Promise.resolve(true)),
        remove: vi.fn(),
        contains: vi.fn(),
        onRemoved: { addListener: vi.fn() },
      },
      storage: { local: area },
    } as unknown as PanelChromeLike;
    const handlers = buildPanelHandlers({
      api,
      state,
      tokens: {
        loadSession: () => Promise.resolve(session),
      } as unknown as TokenStore,
      draw: vi.fn(),
      send: <T>(message: PanelMessage) => panelSend<T>(api, message),
      examMode: {
        handlers: {},
        loadExamMode: () => Promise.resolve(),
        endInFlight: () => false,
      } as unknown as ExamModeWiring,
    });
    await expect(
      handlers.onSignIn({ baseUrl: session.baseUrl }),
    ).rejects.toThrow("core offline");
    expect(state.tab).toBe("scan");
    expect(state.firstRun).toBeUndefined();
    expect(await loadFirstRun(area)).toEqual(seeded);
  });

  it("a panel start without a sign-in starts no first run and keeps the tab", async () => {
    const area = memoryArea();
    const sendMessage = vi.fn((_message: PanelMessage) =>
      Promise.resolve({ ok: true } as PanelReply),
    );
    const api = {
      runtime: { sendMessage },
      permissions: {
        request: vi.fn(() => Promise.resolve(true)),
        remove: vi.fn(() => Promise.resolve(true)),
        contains: vi.fn(() => Promise.resolve(false)),
        onRemoved: { addListener: vi.fn() },
      },
      storage: { local: area },
    } as unknown as PanelChromeLike;
    await bootPanel(root, api);
    window.dispatchEvent(new Event("pagehide"));
    expect(rendered.state?.tab).toBe("scan");
    expect(rendered.state?.firstRun).toBeUndefined();
    expect(await loadFirstRun(area)).toBeUndefined();
    expect(
      sendMessage.mock.calls.some(
        ([message]) => message.type === "panel:tracks",
      ),
    ).toBe(false);
  });
});

/** The page the scan's stored read finds; its one concept is the stored graph. */
const STORED_PAGE = {
  pageKey: "https://ex.test/p",
  url: "https://ex.test/p#top",
  title: "Example",
  text: "Body text",
};
const STORED_GRAPH: GraphPageOut = {
  page_key: STORED_PAGE.pageKey,
  concepts: [{ id: 7, name: "Pregel", trust: "high" }],
  contexts: [],
  mentions: [],
  points: [],
};

/** Panel api for the track and scan handlers: the track list, the page fields and empty rows for the rest. */
function handlerApi(area: StorageArea): PanelChromeLike {
  const sendMessage = vi.fn((message: PanelMessage) => {
    if (message.type === "panel:tracks")
      return Promise.resolve({ ok: true, data: { items: [] } });
    if (message.type === "panel:scanPage")
      return Promise.resolve({ ok: true, data: STORED_PAGE });
    return Promise.resolve({ ok: true, data: [] });
  });
  return {
    runtime: { sendMessage },
    storage: { local: area },
  } as unknown as PanelChromeLike;
}

/** Rows client holding the stored page: one concept, no topic tree, no marks. */
function storedRows(): RowsClient {
  return {
    graphPage: vi.fn(async () => STORED_GRAPH),
    graphTopics: vi.fn(async () => []),
    listConceptMarks: vi.fn(async () => []),
    getPageMarks: vi.fn(async () => null),
  } as unknown as RowsClient;
}

describe("Today tab: first-run steps saved as they happen", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  // Fetch that fails before any answer, as when no model server listens: the save goes on anyway.
  const offlineFetch = vi.fn(() =>
    Promise.reject(new TypeError("offline")),
  ) as unknown as typeof fetch;
  const grantingPermissions = {
    request: vi.fn(() => Promise.resolve(true)),
    remove: vi.fn(() => Promise.resolve(true)),
    contains: vi.fn(() => Promise.resolve(false)),
    onRemoved: { addListener: vi.fn() },
  } as unknown as HostPermissionsApi;

  it("a dated goal, a saved model and a stored page each persist their step while the run is on, and the card stays gone", async () => {
    const area = memoryArea();
    await startFirstRun(area, 0);
    const state = today({
      tab: "tracks",
      firstRun: await loadFirstRun(area),
      trackScreen: { kind: "detail", trackId: 1 },
      trackGoalIds: { 1: 5 },
    });
    const api = handlerApi(area);
    const draw = vi.fn();
    const send = <T>(message: PanelMessage) => panelSend<T>(api, message);

    const tracks = trackHandlers({
      state,
      send,
      draw,
      onPlanPath: vi.fn(),
      area,
    });
    tracks.trackDetail?.onSaveGoalDate("2027-06-01");
    await vi.waitFor(() => expect(state.firstRun?.steps.goal).toBe(true));

    const localModel = localModelHandlers({
      area,
      fetchFn: offlineFetch,
      permissions: grantingPermissions,
      state,
      draw,
    });
    await localModel.onSave(DEFAULT_LOCAL_MODEL_SETTINGS);
    expect(state.firstRun?.steps.model).toBe(true);

    const scan = scanHandlers({
      api,
      area,
      state,
      draw,
      graph: { client: () => storedRows() },
    });
    await scan.loadStoredGraph();
    expect(state.firstRun?.steps.firstPage).toBe(true);

    const saved = await loadFirstRun(area);
    expect(saved?.steps).toEqual({ goal: true, model: true, firstPage: true });
    // A later panel open: no page scanned and no dated goal loaded, so the card must not come back.
    renderPanel(
      root,
      today({ firstRun: saved, modelReady: false, paceGoals: [] }),
      panelHandlers(),
    );
    expect(root.querySelector(".today-first-run")).toBeNull();
  });

  it.each(["the panel's own scan", "a card-started scan's progress"])(
    "%s persists the first-page step",
    async (route) => {
      const area = memoryArea();
      await startFirstRun(area, 0);
      const state = today({ tab: "scan", firstRun: await loadFirstRun(area) });
      // A cancelled reply ends the panel's scan as idle, so it loads the stored rows.
      const api = {
        runtime: {
          sendMessage: vi.fn((message: PanelMessage) =>
            Promise.resolve(
              message.type === "panel:scanPage"
                ? { ok: true, data: STORED_PAGE }
                : { ok: true, cancelled: true },
            ),
          ),
        },
        storage: { local: area },
      } as unknown as PanelChromeLike;
      const scan = scanHandlers({
        api,
        area,
        state,
        draw: vi.fn(),
        graph: { client: () => storedRows() },
      });
      if (route === "the panel's own scan") {
        await scan.onScan();
      } else {
        state.scan = { running: true, chunks: [] };
        scan.onScanProgress({
          type: "scan:progress",
          chunkId: 1,
          index: 0,
          total: 1,
          state: "done",
        });
      }
      await vi.waitFor(async () =>
        expect((await loadFirstRun(area))?.steps.firstPage).toBe(true),
      );
      expect(state.firstRun?.steps.firstPage).toBe(true);
    },
  );

  it("a later panel open on Today with no page shows the first-page step a finished scan saved", async () => {
    const area = memoryArea();
    await startFirstRun(area, 0);
    const state = today({ tab: "scan", firstRun: await loadFirstRun(area) });
    // The finished scan's reply carries one block; the page fields answer the scan's stored-row read.
    const finished: ConceptScanResult = {
      areaId: 1,
      topicId: 2,
      area: "Area",
      topic: "Topic",
      blocks: [{ blockId: "b1", concepts: [] }],
      chunks: [{ chunkId: 0, state: "done" }],
      badLines: 0,
    };
    const api = {
      runtime: {
        sendMessage: vi.fn((message: PanelMessage) => {
          if (message.type === "panel:scanConcepts")
            return Promise.resolve({ ok: true, data: finished });
          if (message.type === "panel:scanPage")
            return Promise.resolve({ ok: true, data: STORED_PAGE });
          return Promise.resolve({ ok: true, data: [] });
        }),
      },
      storage: { local: area },
    } as unknown as PanelChromeLike;
    // No concepts on the page: the row loader then writes no step, so only applyScanReply can save it.
    const emptyRows = {
      ...storedRows(),
      graphPage: vi.fn(async () => ({ ...STORED_GRAPH, concepts: [] })),
    } as unknown as RowsClient;
    const scan = scanHandlers({
      api,
      area,
      state,
      draw: vi.fn(),
      graph: { client: () => emptyRows },
    });
    await scan.onScan();

    const saved = await loadFirstRun(area);
    expect(saved?.steps.firstPage).toBe(true);
    // A later open: a fresh panel state with no page read, no graph and no pace goals.
    await drawPanel(
      root,
      today({ firstRun: saved, modelReady: false, paceGoals: [] }),
      panelHandlers(),
    );
    expect(firstRunDone(root)).toEqual([false, false, true]);
  });

  it("a finished scan persists the first-page step without any page rows loaded", async () => {
    // Arrange: the scan reply is a finished result and the stored rows hold no concept, so only the reply can write the step.
    const area = memoryArea();
    await startFirstRun(area, 0);
    const state = today({ tab: "scan", firstRun: await loadFirstRun(area) });
    // One block: a finished scan with no blocks persists nothing.
    const scanResult = {
      topicId: 7,
      blocks: [{ blockId: "b1", concepts: [] }],
      chunks: [],
    };
    const api = {
      runtime: {
        sendMessage: vi.fn((message: PanelMessage) =>
          Promise.resolve(
            message.type === "panel:scanConcepts"
              ? { ok: true, data: scanResult }
              : { ok: true, cancelled: true },
          ),
        ),
      },
      storage: { local: area },
    } as unknown as PanelChromeLike;
    const rows = {
      ...storedRows(),
      graphPage: vi.fn(async () => ({ ...STORED_GRAPH, concepts: [] })),
    };
    const scan = scanHandlers({
      api,
      area,
      state,
      draw: vi.fn(),
      graph: { client: () => rows },
    });

    // Act
    await scan.onScan();

    // Assert
    await vi.waitFor(async () =>
      expect((await loadFirstRun(area))?.steps.firstPage).toBe(true),
    );
    expect(state.firstRun?.steps.firstPage).toBe(true);
  });

  it("a model saved with no run on creates no first-run record", async () => {
    const area = memoryArea();
    const state = today({ tab: "settings" });
    const localModel = localModelHandlers({
      area,
      fetchFn: offlineFetch,
      permissions: grantingPermissions,
      state,
      draw: vi.fn(),
    });
    await localModel.onSave(DEFAULT_LOCAL_MODEL_SETTINGS);
    expect(state.firstRun).toBeUndefined();
    expect(await loadFirstRun(area)).toBeUndefined();
  });
});
