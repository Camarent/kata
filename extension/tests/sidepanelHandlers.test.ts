import { describe, expect, it, vi } from "vitest";
import type { CourseLink, PanelMessage, ReviewRow } from "../src/messages";
import type { MiniQuestion } from "../src/coreClientTypes";
import type { PanelState } from "../src/sidepanel";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import { SETTINGS_KEYS } from "../src/settingsStore";
import type { SettingsPageHandlers } from "../src/types";
import type { SettingsPage } from "../src/ui/panel/settingsHome";
import type { TokenStore } from "../src/tokenStore";
import { buildPanelHandlers, clearPanelSession, panelSend } from "../src/sidepanelHandlers";

describe("clearPanelSession", () => {
  it("forgets the blocks marked known in the dropped session", () => {
    const state: PanelState = {
      session: null,
      rows: [],
      status: { kind: "idle" },
      knownBlocks: new Set(["b3"]),
    };
    clearPanelSession(state);
    expect(state.knownBlocks?.has("b3")).toBe(false);
    expect(state.knownBlocks?.size ?? 0).toBe(0);
  });
});

/** Settings page handlers with a given open; the other calls are never reached by these tests. */
function settingsPageHandlers(open: (page: SettingsPage) => Promise<void>): SettingsPageHandlers {
  return {
    open,
    onRemoveSite: vi.fn(() => Promise.resolve()),
    onAddSite: vi.fn(() => Promise.resolve()),
    onToggleJokes: vi.fn(() => Promise.resolve()),
    onJokeInterval: vi.fn(() => Promise.resolve()),
    onTheme: vi.fn(() => Promise.resolve()),
    onSignOutOpen: vi.fn(),
    onSignOutCancel: vi.fn(),
    onSignOutConfirm: vi.fn(() => Promise.resolve()),
    onBack: vi.fn(),
  };
}

describe("onOpenSettingsPage", () => {
  for (const page of ["connection", "sites", "jokes", "appearance"] as const) {
    it(`opens the ${page} page through the settings page handlers`, async () => {
      const open = vi.fn((_page: SettingsPage) => Promise.resolve());
      const api = { runtime: { sendMessage: vi.fn() } } as unknown as PanelChromeLike;
      const state: PanelState = { session: null, rows: [], status: { kind: "idle" }, knownBlocks: new Set() };
      const handlers = buildPanelHandlers({
        api,
        state,
        tokens: {} as unknown as TokenStore,
        draw: vi.fn(),
        send: <T>(message: PanelMessage) => panelSend<T>(api, message),
        examMode: { handlers: {}, loadExamMode: () => Promise.resolve(), endInFlight: () => false } as unknown as ExamModeWiring,
        settingsPages: settingsPageHandlers(open),
      });

      await handlers.onOpenSettingsPage?.(page);

      expect(open).toHaveBeenCalledWith(page);
    });
  }

  it("leaves the allowlist page to the settings home, so the page handlers are not opened", async () => {
    const open = vi.fn((_page: SettingsPage) => Promise.resolve());
    const api = { runtime: { sendMessage: vi.fn() } } as unknown as PanelChromeLike;
    const state: PanelState = { session: null, rows: [], status: { kind: "idle" }, knownBlocks: new Set() };
    const handlers = buildPanelHandlers({
      api,
      state,
      tokens: {} as unknown as TokenStore,
      draw: vi.fn(),
      send: <T>(message: PanelMessage) => panelSend<T>(api, message),
      examMode: { handlers: {}, loadExamMode: () => Promise.resolve(), endInFlight: () => false } as unknown as ExamModeWiring,
      settingsPages: settingsPageHandlers(open),
    });

    await handlers.onOpenSettingsPage?.("allowlist");

    expect(open).not.toHaveBeenCalled();
  });
});

describe("onSortCourses", () => {
  it("stores the courses sort and order on the state and redraws, so a later redraw keeps them", () => {
    const api = { runtime: { sendMessage: vi.fn() } } as unknown as PanelChromeLike;
    const state: PanelState = { session: null, rows: [], status: { kind: "idle" }, knownBlocks: new Set() };
    const draw = vi.fn();
    // onSortCourses never reads the token store or the exam mode wiring; the fakes only satisfy buildPanelHandlers.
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

    handlers.onSortCourses?.("added", "inverse");

    expect(state.coursesSort).toBe("added");
    expect(state.coursesOrder).toBe("inverse");
    expect(draw).toHaveBeenCalled();
  });
});

describe("onFocusToggle", () => {
  const HOUR_MS = 3_600_000;

  /** Handlers over a store with the given stored focus end time; `set` is the storage write spy. */
  function focusHandlers(state: PanelState) {
    const set = vi.fn().mockResolvedValue(undefined);
    const api = {
      runtime: { sendMessage: vi.fn() },
      storage: { local: { get: vi.fn().mockResolvedValue({}), set } },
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
    return { handlers, set };
  }

  it("turns focus on for the default three hours when it is off, and writes the end time", async () => {
    const state: PanelState = { session: null, rows: [], status: { kind: "idle" }, knownBlocks: new Set(), focusEnds: null };
    const { handlers, set } = focusHandlers(state);
    const before = Date.now();

    await handlers.onFocusToggle?.();

    expect(state.focusEnds).toBeGreaterThanOrEqual(before + 3 * HOUR_MS);
    expect(state.focusEnds).toBeLessThanOrEqual(Date.now() + 3 * HOUR_MS);
    expect(set).toHaveBeenCalledWith({ [SETTINGS_KEYS.focusEndsAt]: state.focusEnds });
  });

  it("turns focus off when it is on, and writes null", async () => {
    const state: PanelState = {
      session: null,
      rows: [],
      status: { kind: "idle" },
      knownBlocks: new Set(),
      focusEnds: Date.now() + HOUR_MS,
    };
    const { handlers, set } = focusHandlers(state);

    await handlers.onFocusToggle?.();

    expect(state.focusEnds).toBeNull();
    expect(set).toHaveBeenCalledWith({ [SETTINGS_KEYS.focusEndsAt]: null });
  });
});

describe("onReviewSort", () => {
  it("stores the choice, sends it as panel:review and shows the reloaded rows", async () => {
    const row: ReviewRow = { conceptId: 3, label: "Gamma", state: "new", evidence: "", onPage: false };
    const sendMessage = vi.fn((_message: PanelMessage) => Promise.resolve({ ok: true as const, data: [row] }));
    const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
    const state: PanelState = { session: null, rows: [], status: { kind: "idle" }, knownBlocks: new Set() };
    const draw = vi.fn();
    // onReviewSort never reads the token store or the exam mode wiring; the fakes only satisfy buildPanelHandlers.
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

    await handlers.onReviewSort?.({ sort: "added", order: "desc" });

    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:review", choice: { sort: "added", order: "desc" } });
    expect(state.reviewSort).toEqual({ sort: "added", order: "desc" });
    expect(state.review).toEqual([row]);
    expect(state.tab).toBe("review");
    expect(draw).toHaveBeenCalled();
  });

  it("keeps the previous sort choice and shows an error when the reload fails", async () => {
    const sendMessage = vi.fn((_message: PanelMessage) => Promise.resolve({ ok: false as const, error: "down" }));
    const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
    const previous = { sort: "name", order: "asc" } as const;
    const state: PanelState = {
      session: null,
      rows: [],
      status: { kind: "idle" },
      knownBlocks: new Set(),
      reviewSort: previous,
    };
    const draw = vi.fn();
    // onReviewSort never reads the token store or the exam mode wiring; the fakes only satisfy buildPanelHandlers.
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

    await handlers.onReviewSort?.({ sort: "added", order: "desc" });

    expect(state.reviewSort).toEqual(previous);
    expect(state.status).toEqual({ kind: "error", reason: "failed" });
    expect(draw).toHaveBeenCalled();
  });
});

/** Panel handlers over a fake runtime whose sendMessage replies with `reply`; no track screen is open. */
function reviewQuizHarness(reply: unknown) {
  const api = { runtime: { sendMessage: vi.fn().mockResolvedValue(reply) } } as unknown as PanelChromeLike;
  const state: PanelState = {
    session: null,
    rows: [],
    status: { kind: "idle" },
    knownBlocks: new Set(),
    trackScreen: null,
  };
  const draw = vi.fn();
  // onReviewQuiz never reads the token store or the exam mode wiring; the fakes only satisfy buildPanelHandlers.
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
  return { api, state, draw, handlers };
}

const miniQuestion = (id: number): MiniQuestion => ({
  id,
  question: `Question ${id}?`,
  choices: ["a", "b", "c"],
  source_url: "https://example.test/ref",
  tier: 1,
  licence: "CC-BY",
});

describe("onReviewQuiz", () => {
  it("loads the mini quiz and opens its run on the Review tab with no track detail open", async () => {
    const questions = [miniQuestion(1), miniQuestion(2)];
    const { api, state, draw, handlers } = reviewQuizHarness({ ok: true, data: questions });

    await handlers.onReviewQuiz?.();

    expect(api.runtime.sendMessage).toHaveBeenCalledWith({ type: "panel:miniQuiz" });
    expect(state.reviewQuiz).toEqual({ status: "ready", questions, index: 0 });
    expect(state.trackScreen).toBeNull();
    expect(draw).toHaveBeenCalled();
  });

  it("shows the no-questions state when the mini quiz is empty", async () => {
    const { state, handlers } = reviewQuizHarness({ ok: true, data: [] });

    await handlers.onReviewQuiz?.();

    expect(state.reviewQuiz).toEqual({ status: "empty", questions: [], index: 0 });
  });

  it("shows the error state when the mini quiz request is refused", async () => {
    const { state, handlers } = reviewQuizHarness({ ok: false, error: "down" });

    await handlers.onReviewQuiz?.();

    expect(state.reviewQuiz).toEqual({ status: "error", questions: [], index: 0 });
  });

  it("closes the Review quiz run on Stop and keeps the track screen unset", async () => {
    const { state, handlers } = reviewQuizHarness({ ok: true, data: [miniQuestion(1)] });
    await handlers.onReviewQuiz?.();

    handlers.quizRun?.onStop();

    expect(state.reviewQuiz).toBeNull();
    expect(state.trackScreen).toBeNull();
  });

  it("a late mini quiz reply after Stop does not reopen the run", async () => {
    let resolveReply: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => {
      resolveReply = resolve;
    });
    const { state, draw, handlers } = reviewQuizHarness(pending);

    const loading = handlers.onReviewQuiz?.();
    expect(state.reviewQuiz?.status).toBe("loading");
    handlers.quizRun?.onStop();
    expect(state.reviewQuiz).toBeNull();
    const drawsAfterStop = draw.mock.calls.length;

    resolveReply({ ok: true, data: [miniQuestion(1)] });
    await loading;

    expect(state.reviewQuiz).toBeNull();
    expect(draw.mock.calls.length).toBe(drawsAfterStop);
  });

  it("the last Quiz press wins when an earlier mini quiz reply arrives after it", async () => {
    let resolveFirst: (value: unknown) => void = () => {};
    const first = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    const { api, state, handlers } = reviewQuizHarness({ ok: true, data: [] });
    vi.mocked(api.runtime.sendMessage).mockReturnValueOnce(first);
    const earlier = handlers.onReviewQuiz?.();
    await handlers.onReviewQuiz?.();
    expect(state.reviewQuiz).toEqual({ status: "empty", questions: [], index: 0 });

    resolveFirst({ ok: true, data: [miniQuestion(1), miniQuestion(2)] });
    await earlier;

    expect(state.reviewQuiz).toEqual({ status: "empty", questions: [], index: 0 });
  });
});

describe("examResult onOpenItems", () => {
  const course = (id: number, concept_ids: number[]): CourseLink => ({
    id,
    title: `Course ${id}`,
    version: 1,
    concept_ids,
  });

  /** Panel handlers over a listed course set; the other calls are never reached by these tests. */
  function examHarness(courses: CourseLink[]) {
    const api = { runtime: { sendMessage: vi.fn().mockResolvedValue({ ok: true }) } } as unknown as PanelChromeLike;
    const state: PanelState = { session: null, rows: [], status: { kind: "idle" }, knownBlocks: new Set(), courses };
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
    return { api, handlers };
  }

  it("opens the first listed course that covers a wrong concept, through the open course path", () => {
    const { api, handlers } = examHarness([course(4, [1]), course(5, [3, 9]), course(6, [3])]);
    handlers.examResult?.onOpenItems?.([3]);
    expect(api.runtime.sendMessage).toHaveBeenCalledWith({ type: "panel:openCourse", courseId: 5 });
  });

  it("opens nothing when no listed course covers a wrong concept", () => {
    const { api, handlers } = examHarness([course(4, [1])]);
    handlers.examResult?.onOpenItems?.([3]);
    expect(api.runtime.sendMessage).not.toHaveBeenCalled();
  });
});
