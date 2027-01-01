import { afterEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelState } from "../src/sidepanel";
import { buildPanelHandlers, panelSend } from "../src/sidepanelHandlers";
import { examModeWiring, type ExamModeWiring } from "../src/sidepanelExamMode";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { TokenStore } from "../src/tokenStore";
import type { PanelMessage, PanelReply } from "../src/messages";
import type { StudyDailyOut } from "../src/coreClientStudyFront";
import { REMINDER_STATE_KEY } from "../src/reminder";
import { PANEL_CSS } from "../src/ui/panelCss";
import { TODAY_COPY } from "../src/ui/strings";
import { studyMessage } from "../src/ui/userMessage";

const session = { baseUrl: "http://localhost:8000" };
const ITEM = {
  concept_id: 1,
  kind: "review",
  point_id: 10,
  qtype: "recall",
  question_text: "What is a cache?",
} as StudyDailyOut["items"][number];
const GRADED = { ask_id: null, attempt_id: 1, quote: "", status: "graded", verdict: "correct" };

/** A signed-in panel on the Today tab with one daily item due; extra fields are merged in. */
function todayState(extra: Partial<PanelState>): PanelState {
  return {
    session,
    status: { kind: "idle" },
    link: { serverUp: true, unsynced: 0 },
    tab: "today",
    today: { dailyDue: 1 },
    ...extra,
  };
}

/** Pause for the pending Preact re-render after a DOM input. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const roots: HTMLElement[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) root.remove();
});

/** Panel handlers over a fake runtime; draw re-renders the panel into a root attached to the document. */
function harness(state: PanelState, reply: (message: PanelMessage) => PanelReply) {
  const root = document.createElement("div");
  document.body.append(root);
  roots.push(root);
  const sendMessage = vi.fn(async (message: PanelMessage) => reply(message));
  // A fake local area: the reminder state written by a session start is read back from here.
  const stored = new Map<string, unknown>();
  const local = {
    get: vi.fn(async (key: string) => ({ [key]: stored.get(key) })),
    set: vi.fn(async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) stored.set(key, value);
    }),
  };
  const api = { runtime: { sendMessage }, storage: { local } } as unknown as PanelChromeLike;
  const draw = (): void => renderPanel(root, state, handlers);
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
  draw();
  return { root, sendMessage, handlers, draw, local };
}

/** The button of root with this text; the test fails when none shows. */
function buttonNamed(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

/** Replies to the daily read with items, the answer with a graded result, anything else with ok. */
function dailyReply(items: StudyDailyOut["items"]): (message: PanelMessage) => PanelReply {
  return (message) => {
    if (message.type === "panel:studyDaily") return { ok: true, data: { items } };
    if (message.type === "panel:studyDailyAnswer") return { ok: true, data: GRADED };
    return { ok: true, data: { items: [] } };
  };
}

describe("Today tab daily session", () => {
  it("starting the session marks the reminder acted at the current time", async () => {
    const state = todayState({});
    const { root, local } = harness(state, dailyReply([ITEM]));
    await vi.waitFor(() => expect(root.querySelector(".today-suggestion")).not.toBeNull());
    const before = Date.now();
    buttonNamed(root, "Start").click();
    await vi.waitFor(() =>
      expect(local.set).toHaveBeenCalledWith({
        [REMINDER_STATE_KEY]: expect.objectContaining({ ignored: 0, lastActedAt: expect.any(Number) }),
      }),
    );
    const written = local.set.mock.calls[0]?.[0] as Record<string, { lastActedAt: number }>;
    const acted = written[REMINDER_STATE_KEY]?.lastActedAt ?? 0;
    expect(acted).toBeGreaterThanOrEqual(before);
    expect(acted).toBeLessThanOrEqual(Date.now());
  });

  it("starts the session from the daily button and answers one item through the panel runtime", async () => {
    const state = todayState({});
    const { root, sendMessage, handlers } = harness(state, dailyReply([ITEM]));
    expect(handlers.onStartDaily).toBeDefined();
    await vi.waitFor(() => expect(root.querySelector(".today-suggestion")).not.toBeNull());
    buttonNamed(root, "Start").click();
    await vi.waitFor(() => expect(root.querySelector("input.study-turn-answer")).not.toBeNull());
    const input = root.querySelector("input.study-turn-answer");
    if (!(input instanceof HTMLInputElement)) throw new Error("no answer input");
    input.value = "a store of recent items";
    input.dispatchEvent(new Event("input"));
    await flush();
    buttonNamed(root, "Check answer").click();
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "panel:studyDailyAnswer", pointId: 10 })),
    );
  });

  it("Back ends the session and reads the count again", async () => {
    let reads = 0;
    const state = todayState({});
    const { root, sendMessage } = harness(state, (message) => {
      if (message.type === "panel:studyDaily") {
        reads += 1;
        return { ok: true, data: { items: reads === 1 ? [ITEM] : [] } };
      }
      return { ok: true, data: { items: [] } };
    });
    await vi.waitFor(() => expect(root.querySelector(".today-suggestion")).not.toBeNull());
    buttonNamed(root, "Start").click();
    // The session's own read goes first; Back then reads the count, which is the second read.
    await vi.waitFor(() => expect(root.querySelector("input.study-turn-answer")).not.toBeNull());
    buttonNamed(root, "Back").click();
    // The count read gives an empty daily list, so the daily line is gone: the fixture has no tracks, so the no-goals line shows.
    await vi.waitFor(() => expect(root.querySelector(".today-suggestion")).not.toBeNull());
    expect(root.querySelector(".today-suggestion p")?.textContent).toBe(TODAY_COPY.noGoals);
    expect(state.todaySession).toBe(false);
    expect(root.querySelector(".card-daily")).toBeNull();
    expect(sendMessage.mock.calls.filter((call) => call[0].type === "panel:studyDaily")).toHaveLength(2);
  });

  it("a redraw keeps the session and the typed answer", async () => {
    const state = todayState({ todaySession: true });
    const { root, draw } = harness(state, dailyReply([ITEM]));
    await vi.waitFor(() => expect(root.querySelector("input.study-turn-answer")).not.toBeNull());
    const input = root.querySelector("input.study-turn-answer");
    if (!(input instanceof HTMLInputElement)) throw new Error("no answer input");
    input.value = "typed before redraw";
    input.dispatchEvent(new Event("input"));
    await flush();
    draw();
    await flush();
    expect(state.todaySession).toBe(true);
    const after = root.querySelector("input.study-turn-answer");
    expect(after).toBe(input);
    expect((after as HTMLInputElement).value).toBe("typed before redraw");
  });

  it("turning exam mode on ends the shown session", async () => {
    const state = todayState({ todaySession: true });
    const { root, draw } = harness(state, dailyReply([ITEM]));
    await vi.waitFor(() => expect(root.querySelector(".card-daily")).not.toBeNull());
    const wiring = examModeWiring({
      state,
      send: () => Promise.resolve(undefined as never),
      sendMessage: async () => ({ ok: true, data: {} }),
      listConceptAliases: async () => [],
      draw,
    });
    await wiring.loadExamMode();
    draw();
    expect(state.todaySession).toBe(false);
    expect(root.querySelector(".card-daily")).toBeNull();
  });

  it("a daily read with a next step keeps it in the tab state", async () => {
    const nextStep = { kind: "read" as const, goal_name: "Algebra", concept_id: 2, concept_name: "Eigenvalue" };
    const state = todayState({ tab: "scan" });
    const { handlers } = harness(state, (message) =>
      message.type === "panel:studyDaily" ? { ok: true, data: { items: [], next_step: nextStep } } : { ok: true, data: {} },
    );
    await handlers.onTab("today");
    expect(state.today).toEqual({ dailyDue: 0, nextStep });
  });

  it("a failed daily read keeps its error line on the Today tab and sets no next step", async () => {
    const state = todayState({ tab: "scan" });
    const { root, handlers, draw } = harness(state, (message) =>
      message.type === "panel:studyDaily" ? { ok: false, error: "Daily is down" } : { ok: true, data: {} },
    );
    await handlers.onTab("today");
    draw();
    expect(state.today?.nextStep).toBeUndefined();
    expect(root.querySelector(".status")?.textContent).toBe(studyMessage(new Error("Daily is down")));
  });

  it("styles the session controls in the panel stylesheet", () => {
    for (const selector of [".card-daily", ".daily-session", ".daily-error", ".daily-limit .daily-check"]) {
      expect(PANEL_CSS).toContain(selector);
    }
  });
});
