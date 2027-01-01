import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers, type PanelState } from "../src/sidepanel";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { buildPanelHandlers, panelSend } from "../src/sidepanelHandlers";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import type { TokenStore } from "../src/tokenStore";
import type { PanelMessage, PanelReply } from "../src/messages";
import type { GraphPageOut } from "../src/coreClientGraph";
import type { TracksTabProps } from "../src/ui/panel/tracksTab";
import { studyMessage } from "../src/ui/userMessage";
import { PACE_COPY, SCAN_RESULTS_TEXT, TODAY_COPY } from "../src/ui/strings";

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
async function drawPanel(root: HTMLElement, state: PanelState, handlers: PanelHandlers): Promise<void> {
  renderPanel(root, state, handlers);
  await vi.waitFor(() => expect(root.querySelector("wa-tab")).not.toBeNull());
}

/** Waits for the suggestion block of the Today tab, then returns its text and its button label (or null). */
async function suggestionOf(root: HTMLElement): Promise<{ text: string | null | undefined; button: string | null }> {
  await vi.waitFor(() => expect(root.querySelector(".today-suggestion")).not.toBeNull());
  const block = root.querySelector(".today-suggestion");
  return { text: block?.querySelector("p")?.textContent, button: block?.querySelector("button")?.textContent ?? null };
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
    const labels = [...root.querySelectorAll("wa-tab")].map((tab) => tab.textContent);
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
    const graph: GraphPageOut = { concepts: [{ id: 1, name: "Eigenvalue", trust: "core" }], contexts: [], mentions: [], page_key: "p", points: [] };
    await drawPanel(root, today({ today: { dailyDue: 0 }, graph, conceptStates: new Map() }), handlers);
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
    const nextStep = { kind: "read" as const, goal_name: "Algebra", concept_id: 2, concept_name: "Eigenvalue" };
    await drawPanel(root, today({ today: { dailyDue: 0, nextStep } }), handlers);
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Next step: read Eigenvalue for Algebra.");
    expect(shown.button).toBe(SCAN_RESULTS_TEXT.scan);
    root.querySelector<HTMLElement>(".today-action")?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("scan");
  });

  it("an add_source next step names the goal, comes before no goals, and its button opens Goals", async () => {
    const handlers = panelHandlers();
    const nextStep = { kind: "add_source" as const, goal_name: "Algebra", concept_id: null, concept_name: null };
    const tracks: TracksTabProps = { state: "empty", rows: [], sort: "name" };
    await drawPanel(root, today({ today: { dailyDue: 0, nextStep }, tracks }), handlers);
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Next step: add a source to Algebra.");
    expect(shown.button).toBe(SCAN_RESULTS_TEXT.tracks);
    root.querySelector<HTMLElement>(".today-action")?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("tracks");
  });

  it("due daily items win over a next step", async () => {
    const nextStep = { kind: "add_source" as const, goal_name: "Algebra", concept_id: null, concept_name: null };
    await drawPanel(root, today({ today: { dailyDue: 3, nextStep } }), panelHandlers());
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Five minutes: 3 due.");
  });

  it("when no rule applies the rest line shows with no button", async () => {
    const tracks: TracksTabProps = {
      state: "ready",
      rows: [{ id: 1, name: "Track", progress: "0/1", progressPercent: 0, velocity: "-", tooSlow: false }],
      sort: "name",
    };
    await drawPanel(root, today({ today: {}, tracks }), panelHandlers());
    const shown = await suggestionOf(root);
    expect(shown.text).toBe("Nothing is due today. Rest.");
    expect(shown.button).toBeNull();
  });

  it("a failed daily read shows its error text and the next rule still applies", async () => {
    const tracks: TracksTabProps = { state: "empty", rows: [], sort: "name" };
    await drawPanel(root, today({ today: { dailyError: "Daily is down" }, tracks }), panelHandlers());
    const shown = await suggestionOf(root);
    expect(root.querySelector(".status")?.textContent).toBe("Daily is down");
    expect(shown.text).toBe(TODAY_COPY.noGoals);
  });

  it("exam mode on shows no suggestion", async () => {
    await drawPanel(root, today({ examMode: true, today: { dailyDue: 3 } }), panelHandlers());
    await vi.waitFor(() => expect(root.querySelector("wa-tab")).not.toBeNull());
    expect(root.querySelector(".today-suggestion")).toBeNull();
  });

  it("a failed exam-mode read shows no suggestion", async () => {
    await drawPanel(root, today({ examReadFailed: true, today: { dailyDue: 3 } }), panelHandlers());
    await vi.waitFor(() => expect(root.querySelector("wa-tab")).not.toBeNull());
    expect(root.querySelector(".today-suggestion")).toBeNull();
  });

  it("opening Today with exam mode on sends no panel:studyDaily", async () => {
    const state = today({ tab: "scan", examMode: true });
    const { sendMessage, handlers } = tabHarness(state, { ok: true, data: DUE_ITEMS });
    await handlers.onTab("today");
    expect(sendMessage.mock.calls.some((call) => call[0].type === "panel:studyDaily")).toBe(false);
    expect(state.today).toEqual({});
  });

  it("opening Today with a failed exam-mode read sends no panel:studyDaily", async () => {
    const state = today({ tab: "scan", examReadFailed: true });
    const { sendMessage, handlers } = tabHarness(state, { ok: true, data: DUE_ITEMS });
    await handlers.onTab("today");
    expect(sendMessage.mock.calls.some((call) => call[0].type === "panel:studyDaily")).toBe(false);
    expect(state.today).toEqual({});
  });

  it("opening Today with exam mode off reads the daily items and counts them", async () => {
    const state = today({ tab: "scan", examMode: false });
    const { sendMessage, handlers } = tabHarness(state, { ok: true, data: DUE_ITEMS });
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
    const { sendMessage, handlers } = tabHarness(state, { ok: true, data: DUE_ITEMS });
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
    const { handlers } = tabHarness(state, { ok: false, error: "Daily is down" });
    await handlers.onTab("today");
    expect(state.today).toEqual({ dailyError: studyMessage(new Error("Daily is down")) });
  });
});

/** A goal due 31 days from today (UTC) with 90 concepts left at 5 a week: behind, 21 a week to make the date. */
function behindGoal(): { name: string; known: number; total: number; velocityPerWeek: number; deadline: string } {
  const deadline = new Date(Date.now() + 31 * 86_400_000).toISOString().slice(0, 10);
  return { name: "Algebra", known: 10, total: 100, velocityPerWeek: 5, deadline };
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
  const api = { runtime: { sendMessage: vi.fn() }, storage: { local: area } } as unknown as PanelChromeLike;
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
    await vi.waitFor(() => expect(root.querySelector(".today-pace")).not.toBeNull());
    const card = root.querySelector(".today-pace");
    expect(card?.querySelector("p")?.textContent).toBe(PACE_COPY.behind("Algebra", 21));
    const labels = [...(card?.querySelectorAll("button") ?? [])].map((button) => button.textContent);
    expect(labels).toEqual([PACE_COPY.gotIt, PACE_COPY.changeDate]);
  });

  it("Change date opens the Goals tab", async () => {
    const handlers = panelHandlers();
    await drawPanel(root, today({ today: { dailyDue: 0 }, paceGoals: [behindGoal()] }), handlers);
    await vi.waitFor(() => expect(root.querySelector(".today-pace")).not.toBeNull());
    const changeDate = [...(root.querySelectorAll<HTMLElement>(".today-pace button"))][1];
    changeDate?.click();
    expect(handlers.onTab).toHaveBeenCalledWith("tracks");
  });

  it("exam mode on shows no pace card even with a behind goal", async () => {
    await drawPanel(root, today({ examMode: true, today: {}, paceGoals: [behindGoal()] }), panelHandlers());
    await vi.waitFor(() => expect(root.querySelector(".today")).not.toBeNull());
    expect(root.querySelector(".today-pace")).toBeNull();
  });

  it("Got it stores the dismissal time in local storage and hides the card", async () => {
    const state = today({ today: { dailyDue: 0 }, paceGoals: [behindGoal()] });
    const { area, handlers } = paceHarness(state);
    await drawPanel(root, state, handlers);
    await vi.waitFor(() => expect(root.querySelector(".today-pace")).not.toBeNull());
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
