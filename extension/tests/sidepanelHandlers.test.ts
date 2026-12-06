import { describe, expect, it, vi } from "vitest";
import type { PanelMessage, ReviewRow } from "../src/messages";
import type { PanelState } from "../src/sidepanel";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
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
