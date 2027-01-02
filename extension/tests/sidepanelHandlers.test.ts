import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CourseLink,
  PanelMessage,
  PanelReply,
  ReviewRow,
} from "../src/messages";
import type {
  AllowedSource,
  ExamResult,
  Goal,
  GoalSource,
  MatchQuestion,
  MergeReason,
  MiniQuestion,
  Track,
} from "../src/coreClientTypes";
import type { GraphConceptOut } from "../src/coreClient";
import type { ScanPageInfo } from "../src/messages";
import type { PanelState } from "../src/sidepanel";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import { SETTINGS_KEYS } from "../src/settingsStore";
import { coursePoll } from "../src/coursePoll";
import type { SettingsPageHandlers } from "../src/types";
import type { SettingsPage } from "../src/ui/panel/settingsHome";
import { TokenStore } from "../src/tokenStore";
import { CoreHttpError } from "../src/coreClient";
import {
  buildPanelHandlers,
  clearPanelSession,
  panelSend,
  type PanelHandlerDeps,
} from "../src/sidepanelHandlers";
import { renderScanTab } from "../src/sidepanelViews";
import { startRun } from "../src/ui/choiceQuizRun";
import { TEXT_MATCH } from "../src/ui/strings";
import { userMessage } from "../src/ui/userMessage";
import { coreReply } from "./helpers/coreMocks";

describe("clearPanelSession", () => {
  it("forgets the allowed sources of the dropped session", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      allowlist: [{ id: 1, host: "a.example", tier: 1, status: "trusted" }],
    };
    clearPanelSession(state);
    expect(state.allowlist).toBeUndefined();
  });

  it("drops the link state of the dropped server, so the next header cannot show its serverUp", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      link: { serverUp: true, unsynced: 0 },
    };
    clearPanelSession(state);
    expect(state.link).toBeUndefined();
  });

  it("drops the add-source draft and the track screen, so no pasted text reaches the next account", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      sourceAddDraft: "pasted source text",
      sourceAddStatus: "reading",
      trackScreen: { kind: "detail", trackId: 7 },
    };
    clearPanelSession(state);
    expect(state.sourceAddDraft).toBeUndefined();
    expect(state.sourceAddStatus).toBeUndefined();
    expect(state.trackScreen).toBeNull();
  });

  it("drops the lower questions, their last refusal and the open concept evidence of the dropped session", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      lowerQuestions: [],
      lowerQuestionError: "refused text",
      conceptEvidence: { conceptId: 10, record: null, error: null },
    };
    clearPanelSession(state);
    expect(state.lowerQuestions).toBeUndefined();
    expect(state.lowerQuestionError).toBeUndefined();
    expect(state.conceptEvidence).toBeNull();
  });

  it("drops the pace goals, Today tab, first-run record, goal date error and pace dismissal of the dropped account", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      paceGoals: [{ name: "Goal of old account", known: 1, total: 2, velocityPerWeek: 0, deadline: "2026-06-01" }],
      today: {},
      firstRun: { steps: { goal: true, model: false, firstPage: false }, skipped: false },
      goalDateFailed: { trackId: 1, deadline: "2026-01-01" },
      paceDismissedAt: 123,
    };
    clearPanelSession(state);
    expect(state.paceGoals).toBeUndefined();
    expect(state.today).toBeUndefined();
    expect(state.firstRun).toBeNull();
    expect(state.goalDateFailed).toBeUndefined();
    expect(state.paceDismissedAt).toBeNull();
  });
});

describe("disconnect removes the stored first-run record and pace dismissal", () => {
  it("deletes both keys from storage and keeps other keys", async () => {
    const stored = new Map<string, unknown>([
      ["firstRun", { steps: {}, skipped: false }],
      ["paceDismissedAt", 123],
      ["otherKey", "kept"],
    ]);
    const storageArea = {
      get: (key: string) => Promise.resolve({ [key]: stored.get(key) }),
      set: (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) stored.set(key, value);
        return Promise.resolve();
      },
      remove: (key: string) => {
        stored.delete(key);
        return Promise.resolve();
      },
    };
    const api = {
      runtime: { sendMessage: vi.fn(() => Promise.resolve({ ok: true })) },
      storage: { local: storageArea },
    } as unknown as PanelChromeLike;
    const state: PanelState = { session: null, status: { kind: "idle" } };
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

    await handlers.onDisconnect?.();

    expect(stored.has("firstRun")).toBe(false);
    expect(stored.has("paceDismissedAt")).toBe(false);
    expect(stored.get("otherKey")).toBe("kept");
  });
});

describe("sign-in to another server drops the previous account's panel data and stored records", () => {
  it("clears the pace goals, Today tab and stored records, then starts a fresh first run", async () => {
    const stored = new Map<string, unknown>([
      ["kata.session", { baseUrl: "http://localhost:9000", token: "new" }],
      ["firstRun", { steps: { goal: true, model: true, firstPage: true }, skipped: false }],
      ["paceDismissedAt", 123],
    ]);
    const storageArea = {
      get: (key: string) => Promise.resolve({ [key]: stored.get(key) }),
      set: (items: Record<string, unknown>) => {
        for (const [key, value] of Object.entries(items)) stored.set(key, value);
        return Promise.resolve();
      },
      remove: (key: string) => {
        stored.delete(key);
        return Promise.resolve();
      },
    };
    const api = {
      runtime: {
        sendMessage: vi.fn((message: PanelMessage) =>
          Promise.resolve(message.type === "panel:signIn" ? { ok: true, data: null } : { ok: true, data: { items: [] } }),
        ),
      },
      permissions: { request: vi.fn(() => Promise.resolve(true)), remove: vi.fn(() => Promise.resolve(true)) },
      storage: { local: storageArea },
    } as unknown as PanelChromeLike;
    const state: PanelState = {
      session: { baseUrl: "http://localhost:8000" },
      status: { kind: "idle" },
      paceGoals: [{ name: "Goal of old account", known: 1, total: 2, velocityPerWeek: 0, deadline: "2026-06-01" }],
      today: {},
    };
    const handlers = buildPanelHandlers({
      api,
      state,
      tokens: new TokenStore(storageArea),
      draw: vi.fn(),
      send: <T>(message: PanelMessage) => panelSend<T>(api, message),
      examMode: {
        handlers: {},
        loadExamMode: () => Promise.resolve(),
        endInFlight: () => false,
      } as unknown as ExamModeWiring,
    });

    await handlers.onSignIn?.({ baseUrl: "http://localhost:9000" });

    expect(state.paceGoals).toBeUndefined();
    expect(state.today).toBeUndefined();
    // The old record was removed, so the new account (no tracks) starts a fresh one instead of getting null.
    const freshRecord = { steps: { goal: false, model: false, firstPage: false }, skipped: false };
    expect(state.firstRun).toEqual(freshRecord);
    expect(stored.get("firstRun")).toEqual(freshRecord);
    expect(stored.has("paceDismissedAt")).toBe(false);
  });
});

/** Settings page handlers with a given open; the other calls are never reached by these tests. */
function settingsPageHandlers(
  open: (page: SettingsPage) => Promise<void>,
): SettingsPageHandlers {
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
    onChangeServer: vi.fn(),
    onDisconnect: vi.fn(() => Promise.resolve()),
  };
}

describe("onOpenSettingsPage", () => {
  for (const page of ["connection", "sites", "jokes", "appearance"] as const) {
    it(`opens the ${page} page through the settings page handlers`, async () => {
      const open = vi.fn((_page: SettingsPage) => Promise.resolve());
      const api = {
        runtime: { sendMessage: vi.fn() },
      } as unknown as PanelChromeLike;
      const state: PanelState = {
        session: null,
        status: { kind: "idle" },
      };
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
        settingsPages: settingsPageHandlers(open),
      });

      await handlers.onOpenSettingsPage?.(page);

      expect(open).toHaveBeenCalledWith(page);
    });
  }

  for (const page of ["models", "allowlist"] as const) {
    it(`opens the ${page} page directly on the panel state, without the store page handlers`, async () => {
      const open = vi.fn((_page: SettingsPage) => Promise.resolve());
      const api = {
        runtime: { sendMessage: vi.fn() },
      } as unknown as PanelChromeLike;
      const state: PanelState = {
        session: null,
        status: { kind: "idle" },
      };
      const draw = vi.fn();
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
        settingsPages: settingsPageHandlers(open),
      });

      await handlers.onOpenSettingsPage?.(page);

      expect(state.settingsPage).toBe(page);
      expect(draw).toHaveBeenCalled();
      expect(open).not.toHaveBeenCalled();
    });
  }
});

describe("Allowed sources page", () => {
  const CORE_URL = "http://core.test";
  const TRUSTED: AllowedSource = {
    id: 1,
    host: "a.example",
    tier: 1,
    status: "trusted",
  };
  const PENDING: AllowedSource = {
    id: 2,
    host: "b.example",
    tier: 2,
    status: "pending",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Stubs fetch: each "METHOD /path" key returns its reply; the spy records every call. */
  function stubCore(replies: Record<string, () => Response>) {
    const fetchSpy = vi.fn((input: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${new URL(input).pathname}`;
      const reply = replies[key];
      if (reply === undefined) throw new Error(`unexpected request ${key}`);
      return Promise.resolve(reply());
    });
    vi.stubGlobal("fetch", fetchSpy);
    return fetchSpy;
  }

  /** Handlers over a state with an open session at CORE_URL. */
  function allowlistHandlers(allowlist: AllowedSource[] | null | undefined) {
    const api = {
      runtime: { sendMessage: vi.fn() },
    } as unknown as PanelChromeLike;
    const state: PanelState = {
      session: { baseUrl: CORE_URL },
      status: { kind: "idle" },
      allowlist,
    };
    const draw = vi.fn();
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
    return { handlers, state, draw };
  }

  it("loads the allowed sources into the state when the page opens", async () => {
    const fetchSpy = stubCore({
      "GET /quiz/sources": () =>
        coreReply("GET /quiz/sources", [TRUSTED, PENDING]),
    });
    const { handlers, state } = allowlistHandlers(undefined);

    await handlers.onOpenSettingsPage?.("allowlist");

    expect(state.settingsPage).toBe("allowlist");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(state.allowlist).toEqual([TRUSTED, PENDING]);
  });

  it("trusts a pending source, then reloads the list", async () => {
    const trustedNow: AllowedSource = { ...PENDING, status: "trusted" };
    const fetchSpy = stubCore({
      "POST /quiz/sources/2/trust": () =>
        coreReply("POST /quiz/sources/{source_id}/trust", undefined),
      "GET /quiz/sources": () =>
        coreReply("GET /quiz/sources", [TRUSTED, trustedNow]),
    });
    const { handlers, state } = allowlistHandlers([PENDING]);

    await handlers.onTrustSource?.(2);

    expect(fetchSpy).toHaveBeenCalledWith(
      `${CORE_URL}/quiz/sources/2/trust`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(state.allowlist).toEqual([TRUSTED, trustedNow]);
  });

  it("removes a source, then reloads the list", async () => {
    const fetchSpy = stubCore({
      "POST /quiz/sources/1/revoke": () =>
        coreReply("POST /quiz/sources/{source_id}/revoke", undefined),
      "GET /quiz/sources": () => coreReply("GET /quiz/sources", []),
    });
    const { handlers, state } = allowlistHandlers([TRUSTED]);

    await handlers.onRemoveSource?.(1);

    expect(fetchSpy).toHaveBeenCalledWith(
      `${CORE_URL}/quiz/sources/1/revoke`,
      expect.objectContaining({ method: "POST" }),
    );
    expect(state.allowlist).toEqual([]);
  });

  it("shows the failed status and keeps the list when signed out", async () => {
    const fetchSpy = stubCore({
      "GET /quiz/sources": () => coreReply("GET /quiz/sources", [TRUSTED]),
    });
    const { handlers, state, draw } = allowlistHandlers([TRUSTED]);
    state.session = null;

    await handlers.onOpenSettingsPage?.("allowlist");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(state.allowlist).toEqual([TRUSTED]);
    expect(state.status).toEqual({ kind: "error", reason: "failed" });
    expect(draw).toHaveBeenCalled();
  });

  it("keeps the last list and shows the failed status when trust is refused", async () => {
    const fetchSpy = stubCore({
      // A 500 refusal stays a raw Response: the route declares only status 204, so coreReply cannot type it.
      "POST /quiz/sources/2/trust": () =>
        new Response(JSON.stringify({ error: "refused" }), { status: 500 }),
      "GET /quiz/sources": () => coreReply("GET /quiz/sources", []),
    });
    const { handlers, state, draw } = allowlistHandlers([PENDING]);

    await handlers.onTrustSource?.(2);

    expect(state.allowlist).toEqual([PENDING]);
    expect(state.status).toEqual({ kind: "error", reason: "failed" });
    expect(draw).toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalledWith(
      `${CORE_URL}/quiz/sources`,
      expect.anything(),
    );
  });
});

describe("onSortCourses", () => {
  it("stores the courses sort and order on the state and redraws, so a later redraw keeps them", () => {
    const api = {
      runtime: { sendMessage: vi.fn() },
    } as unknown as PanelChromeLike;
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
    };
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

describe("onShowQueue", () => {
  it("is exposed on the panel handlers and leaves the queue unset when no session is open", async () => {
    const api = {
      runtime: { sendMessage: vi.fn() },
    } as unknown as PanelChromeLike;
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
    };
    const draw = vi.fn();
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

    expect(typeof handlers.onShowQueue).toBe("function");
    await handlers.onShowQueue?.();

    expect(state.queue ?? null).toBeNull();
    expect(draw).not.toHaveBeenCalled();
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
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      focusEnds: null,
    };
    const { handlers, set } = focusHandlers(state);
    const before = Date.now();

    await handlers.onFocusToggle?.();

    expect(state.focusEnds).toBeGreaterThanOrEqual(before + 3 * HOUR_MS);
    expect(state.focusEnds).toBeLessThanOrEqual(Date.now() + 3 * HOUR_MS);
    expect(set).toHaveBeenCalledWith({
      [SETTINGS_KEYS.focusEndsAt]: state.focusEnds,
    });
  });

  it("turns focus off when it is on, and writes null", async () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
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
    const row: ReviewRow = {
      conceptId: 3,
      label: "Gamma",
      state: "new",
      evidence: "",
      onPage: false,
    };
    const sendMessage = vi.fn((_message: PanelMessage) =>
      Promise.resolve({ ok: true as const, data: [row] }),
    );
    const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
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

    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:review",
      choice: { sort: "added", order: "desc" },
    });
    expect(state.reviewSort).toEqual({ sort: "added", order: "desc" });
    expect(state.review).toEqual([row]);
    expect(state.tab).toBe("review");
    expect(draw).toHaveBeenCalled();
  });

  it("keeps the previous sort choice and shows an error when the reload fails", async () => {
    const sendMessage = vi.fn((_message: PanelMessage) =>
      Promise.resolve({ ok: false as const, error: "down" }),
    );
    const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
    const previous = { sort: "name", order: "asc" } as const;
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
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

describe("onReviewSort with held replies", () => {
  const CONFIRMED = { sort: "name", order: "asc" } as const;
  const CLICK_A = { sort: "added", order: "desc" } as const;
  const CLICK_B = { sort: "name", order: "desc" } as const;

  /** Handlers whose panel:review replies are held until the test resolves them, in send order. */
  function heldReviewHarness() {
    const resolvers: Array<(reply: unknown) => void> = [];
    const sendMessage = vi.fn(
      (_message: PanelMessage) =>
        new Promise<unknown>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      reviewSort: CONFIRMED,
    };
    // Each draw records the review sort it shows, so a test reads what the panel displayed last.
    const shownSorts: unknown[] = [];
    const draw = vi.fn(() => {
      shownSorts.push(state.reviewSort);
    });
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
    return { handlers, state, resolvers, shownSorts, draw };
  }

  it("keeps the last confirmed sort when both held clicks fail, and draws that sort", async () => {
    const { handlers, state, resolvers, shownSorts } = heldReviewHarness();

    const clickA = handlers.onReviewSort?.(CLICK_A);
    const clickB = handlers.onReviewSort?.(CLICK_B);
    resolvers[0]?.({ ok: false, error: "down" });
    resolvers[1]?.({ ok: false, error: "down" });
    await Promise.all([clickA, clickB]);

    expect(state.reviewSort).toEqual(CONFIRMED);
    expect(shownSorts.at(-1)).toEqual(CONFIRMED);
  });

  it("shows the confirmed click A when a later click B fails", async () => {
    const { handlers, state, resolvers } = heldReviewHarness();

    const clickA = handlers.onReviewSort?.(CLICK_A);
    resolvers[0]?.({ ok: true, data: [] });
    await clickA;
    const clickB = handlers.onReviewSort?.(CLICK_B);
    resolvers[1]?.({ ok: false, error: "down" });
    await clickB;

    expect(state.reviewSort).toEqual(CLICK_A);
  });

  it("shows click B when click A fails and a later click B succeeds", async () => {
    const { handlers, state, resolvers } = heldReviewHarness();

    const clickA = handlers.onReviewSort?.(CLICK_A);
    const clickB = handlers.onReviewSort?.(CLICK_B);
    // Both choices show while their reloads are pending.
    expect(state.reviewSort).toEqual(CLICK_B);
    resolvers[0]?.({ ok: false, error: "down" });
    await clickA;
    resolvers[1]?.({ ok: true, data: [] });
    await clickB;

    expect(state.reviewSort).toEqual(CLICK_B);
  });

  it("keeps click B when its reply comes first and the older click A replies ok after", async () => {
    const { handlers, state, resolvers } = heldReviewHarness();

    const clickA = handlers.onReviewSort?.(CLICK_A);
    const clickB = handlers.onReviewSort?.(CLICK_B);
    resolvers[1]?.({ ok: true, data: [] });
    await clickB;
    resolvers[0]?.({ ok: true, data: [] });
    await clickA;

    expect(state.reviewSort).toEqual(CLICK_B);
  });

  it("keeps click B rows when its reply comes first and the older click A replies ok after", async () => {
    const { handlers, state, resolvers } = heldReviewHarness();
    const rowsA = [{ id: "row-a" }];
    const rowsB = [{ id: "row-b" }];

    const clickA = handlers.onReviewSort?.(CLICK_A);
    const clickB = handlers.onReviewSort?.(CLICK_B);
    resolvers[1]?.({ ok: true, data: rowsB });
    await clickB;
    resolvers[0]?.({ ok: true, data: rowsA });
    await clickA;

    expect(state.review).toEqual(rowsB);
    expect(state.tab).toBe("review");
  });

  it("keeps the status clear when the older click A fails after click B loads", async () => {
    const { handlers, state, resolvers } = heldReviewHarness();

    const clickA = handlers.onReviewSort?.(CLICK_A);
    const clickB = handlers.onReviewSort?.(CLICK_B);
    resolvers[1]?.({ ok: true, data: [] });
    await clickB;
    resolvers[0]?.({ ok: false, error: "down" });
    await clickA;

    expect(state.status).toEqual({ kind: "idle" });
    expect(state.reviewSort).toEqual(CLICK_B);
  });

  it("keeps showing pending click B when the older click A fails", async () => {
    const { handlers, state, resolvers } = heldReviewHarness();

    const clickA = handlers.onReviewSort?.(CLICK_A);
    const clickB = handlers.onReviewSort?.(CLICK_B);
    resolvers[0]?.({ ok: false, error: "down" });
    await clickA;

    expect(state.reviewSort).toEqual(CLICK_B);
    resolvers[1]?.({ ok: true, data: [] });
    await clickB;
  });

  it("reverts to the last confirmed sort when click B fails while older click A is pending, and a late ok A does not overwrite it", async () => {
    const { handlers, state, resolvers } = heldReviewHarness();

    const clickA = handlers.onReviewSort?.(CLICK_A);
    const clickB = handlers.onReviewSort?.(CLICK_B);
    resolvers[1]?.({ ok: false, error: "down" });
    await clickB;

    expect(state.reviewSort).toEqual(CONFIRMED);

    resolvers[0]?.({ ok: true, data: [] });
    await clickA;

    expect(state.reviewSort).toEqual(CONFIRMED);
  });
});

describe("onSortCourses draw", () => {
  it("sets the sort and order and draws once", () => {
    const api = {
      runtime: { sendMessage: vi.fn() },
    } as unknown as PanelChromeLike;
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
    };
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
    expect(draw).toHaveBeenCalledTimes(1);
  });
});

/** Panel handlers over a fake runtime whose sendMessage replies with `reply`; no track screen is open. */
function reviewQuizHarness(reply: unknown) {
  const api = {
    runtime: { sendMessage: vi.fn().mockResolvedValue(reply) },
  } as unknown as PanelChromeLike;
  const state: PanelState = {
    session: null,
    status: { kind: "idle" },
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
    const { api, state, draw, handlers } = reviewQuizHarness({
      ok: true,
      data: questions,
    });

    await handlers.onReviewQuiz?.();

    expect(api.runtime.sendMessage).toHaveBeenCalledWith({
      type: "panel:miniQuiz",
    });
    expect(state.reviewQuiz).toEqual({ status: "ready", run: startRun(questions) });
    expect(state.trackScreen).toBeNull();
    expect(draw).toHaveBeenCalled();
  });

  it("shows the no-questions state when the mini quiz is empty", async () => {
    const { state, handlers } = reviewQuizHarness({ ok: true, data: [] });

    await handlers.onReviewQuiz?.();

    expect(state.reviewQuiz).toEqual({ status: "empty" });
  });

  it("shows the error state when the mini quiz request is refused", async () => {
    const { state, handlers } = reviewQuizHarness({ ok: false, error: "down" });

    await handlers.onReviewQuiz?.();

    expect(state.reviewQuiz).toEqual({ status: "error" });
  });

  it("closes the Review quiz run on Stop and keeps the track screen unset", async () => {
    const { state, handlers } = reviewQuizHarness({
      ok: true,
      data: [miniQuestion(1)],
    });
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
    let resolveFirst: (value: PanelReply) => void = () => {};
    const first = new Promise<PanelReply>((resolve) => {
      resolveFirst = resolve;
    });
    const { api, state, handlers } = reviewQuizHarness({ ok: true, data: [] });
    vi.mocked(api.runtime.sendMessage).mockReturnValueOnce(first);
    const earlier = handlers.onReviewQuiz?.();
    await handlers.onReviewQuiz?.();
    expect(state.reviewQuiz).toEqual({ status: "empty" });

    resolveFirst({ ok: true, data: [miniQuestion(1), miniQuestion(2)] });
    await earlier;

    expect(state.reviewQuiz).toEqual({ status: "empty" });
  });
});

describe("examResult onOpenItems", () => {
  const course = (id: number, concept_ids: number[]): CourseLink => ({
    id,
    title: `Course ${id}`,
    version: 1,
    state: "ready",
    concept_ids,
  });

  /** Panel handlers over a listed course set; the other calls are never reached by these tests. */
  function examHarness(courses: CourseLink[]) {
    const api = {
      runtime: { sendMessage: vi.fn().mockResolvedValue({ ok: true }) },
    } as unknown as PanelChromeLike;
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      courses,
    };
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
    return { api, handlers, state };
  }

  const examResultScreen = {
    kind: "result" as const,
    result: {
      id: 7,
      origin: "web",
      taken_at: "2026-11-26T10:00:00Z",
      passed: false,
      score: 0.2,
      status: "pending",
      concepts: [{ concept_id: 3, correct: false, confirmed: false }],
    } satisfies ExamResult,
  };

  it("opens the first listed course that covers a wrong concept, through the open course path", async () => {
    const { api, handlers, state } = examHarness([
      course(4, [1]),
      course(5, [3, 9]),
      course(6, [3]),
    ]);
    state.examScreen = { ...examResultScreen };
    handlers.examResult?.onOpenItems?.([3]);
    expect(api.runtime.sendMessage).toHaveBeenCalledWith({
      type: "panel:openCourse",
      courseId: 5,
    });
    // The open lands on Goals with the course page: the tab is tracks and the exam result is gone.
    await vi.waitFor(() => {
      expect(state.tab).toBe("tracks");
    });
    expect(state.trackScreen).toBeNull();
    expect(state.examScreen).toBeNull();
  });

  it("opens nothing when no listed course covers a wrong concept", () => {
    const { api, handlers } = examHarness([course(4, [1])]);
    handlers.examResult?.onOpenItems?.([3]);
    expect(api.runtime.sendMessage).not.toHaveBeenCalled();
  });
});

describe("track list goals and source add", () => {
  it("loading the Tracks tab for 3 tracks sends one panel:trackGoals and no panel:goals", async () => {
    const threeTracks = {
      items: [track(1, "Rust"), track(2, "Go"), track(3, "Zig")],
      next_before_id: null,
    };
    const { sendMessage, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: threeTracks },
      "panel:trackGoals": { ok: true, data: { 1: [goal()], 2: [], 3: [] } },
    });

    await handlers.onTab("tracks");

    const types = sendMessage.mock.calls.map(([message]) => message.type);
    expect(types.filter((type) => type === "panel:trackGoals")).toHaveLength(1);
    expect(types).not.toContain("panel:goals");
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:trackGoals",
      trackIds: [1, 2, 3],
    });
  });

  it("source add with pasted text sends it to the track's first goal, then reloads the sources", async () => {
    const { sendMessage, state, handlers } = trackPanel(
      {
        "panel:tracks": { ok: true, data: trackPage },
        "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
        "panel:addGoalSource": { ok: true, data: {} },
        "panel:goalSources": { ok: true, data: [] },
      },
      () =>
        Promise.resolve([
          { id: 4, label: "Ownership", topic: "Memory", area: "Rust" },
        ]),
    );
    await handlers.onTab("tracks");
    state.trackScreen = { kind: "source-add", trackId: 1 };

    handlers.sourceAdd?.onAddSource("hello world");
    await vi.waitFor(() =>
      expect(state.trackScreen?.kind).toBe("source-confirm"),
    );
    handlers.sourceConfirm?.onAddToTrack();

    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "panel:goalSources",
        trackId: 1,
        goalId: 7,
      }),
    );
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:addGoalSource",
      trackId: 1,
      goalId: 7,
      input: {
        kind: "text",
        label: "hello world",
        body: "hello world",
        concept_ids: [4],
      },
    });
  });

  it("a refused source add keeps the confirm screen with its add-failed line", async () => {
    const { state, handlers } = trackPanel(
      {
        "panel:tracks": { ok: true, data: trackPage },
        "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
        "panel:addGoalSource": { ok: false, error: "gone" },
      },
      () =>
        Promise.resolve([
          { id: 4, label: "Ownership", topic: "Memory", area: "Rust" },
        ]),
    );
    await handlers.onTab("tracks");
    state.trackScreen = { kind: "source-add", trackId: 1 };

    handlers.sourceAdd?.onAddSource("hello world");
    await vi.waitFor(() =>
      expect(state.trackScreen?.kind).toBe("source-confirm"),
    );
    handlers.sourceConfirm?.onAddToTrack();

    await vi.waitFor(() =>
      expect(state.trackScreen).toMatchObject({
        kind: "source-confirm",
        failed: false,
        addFailed: true,
      }),
    );
  });

  it("a track without a goal id sends nothing and sets the failed status", async () => {
    const { sendMessage, state, handlers } = trackPanel({});
    state.trackScreen = { kind: "source-add", trackId: 1 };

    handlers.sourceAdd?.onAddSource("hello world");

    expect(state.sourceAddStatus).toBe("failed");
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

/** A reply the panel fake gives for one message type. */
type FakeReply = { ok: true; data?: unknown } | { ok: false; error: string };

/** Panel fake: each message type answers from `replies`; an unlisted type answers ok with no data. */
function trackPanel(
  replies: Record<string, FakeReply>,
  readSource?: PanelHandlerDeps["readSource"],
) {
  const sendMessage = vi.fn((message: PanelMessage) =>
    Promise.resolve(replies[message.type] ?? { ok: true as const }),
  );
  const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
  const state: PanelState = {
    session: null,
    status: { kind: "idle" },
  };
  const draw = vi.fn();
  // The track handlers never read the token store or the exam mode wiring; the fakes only satisfy buildPanelHandlers.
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
    readSource,
  });
  return { sendMessage, state, draw, handlers };
}

/** A track as the core sends it (`TrackOut`). */
const track = (id: number, name: string): Track => ({
  id,
  name,
  deadline: "2026-12-31",
  priority: 1,
  status: "active",
  items: [],
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

/** A goal as the core sends it (`GoalOut`): half known, 0.4 concepts a week, behind the deadline. */
const goal = (overrides: Partial<Goal> = {}): Goal => ({
  id: 7,
  track_id: 1,
  name: "Rust basics",
  deadline: "2026-12-31",
  created_at: "2026-01-01T00:00:00Z",
  known: 2,
  total: 4,
  progress: 0.5,
  velocity_per_day: 0.4 / 7,
  pace: "slow",
  projected_finish: null,
  ...overrides,
});

const trackPage = { items: [track(1, "Rust")], next_before_id: null };

describe("onSortTracks", () => {
  /** Rows as loadTrackList leaves them: ids 1, 2, 3 with names and added dates out of order. */
  const sortRows = [
    {
      id: 1,
      name: "Zig",
      progress: "",
      progressPercent: null,
      velocity: "",
      tooSlow: false,
      added: "2026-01-03T00:00:00Z",
      priority: 2,
    },
    {
      id: 2,
      name: "Rust",
      progress: "",
      progressPercent: null,
      velocity: "",
      tooSlow: false,
      added: "2026-01-01T00:00:00Z",
      priority: 1,
    },
    {
      id: 3,
      name: "Go",
      progress: "",
      progressPercent: null,
      velocity: "",
      tooSlow: false,
      added: "2026-01-02T00:00:00Z",
      priority: 3,
    },
  ];

  it("sorts the rows by name and draws once", () => {
    const { state, draw, handlers } = trackPanel({});
    state.tracks = { state: "ready", rows: sortRows, sort: "viewed", order: "direct" };

    handlers.onSortTracks?.("name", "direct");

    expect(state.tracks?.rows.map((row) => row.id)).toEqual([3, 2, 1]);
    expect(state.tracks?.sort).toBe("name");
    expect(state.tracks?.order).toBe("direct");
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("sorts the rows by added in the inverse order and does nothing when the tracks are not loaded", () => {
    const { state, draw, handlers } = trackPanel({});
    state.tracks = { state: "ready", rows: sortRows, sort: "name", order: "direct" };

    handlers.onSortTracks?.("added", "inverse");

    expect(state.tracks?.rows.map((row) => row.id)).toEqual([1, 3, 2]);
    expect(draw).toHaveBeenCalledTimes(1);

    state.tracks = undefined;
    draw.mockClear();
    handlers.onSortTracks?.("name", "direct");

    expect(state.tracks).toBeUndefined();
    expect(draw).not.toHaveBeenCalled();
  });
});

describe("track goals", () => {
  it("the rows and the detail take progress, velocity and pace from the first goal", async () => {
    const { sendMessage, state, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
    });

    await handlers.onTab("tracks");

    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:trackGoals",
      trackIds: [1],
    });
    expect(state.tracks?.rows[0]).toMatchObject({
      progress: "50%",
      tooSlow: true,
    });
    expect(state.trackViews?.[1]).toMatchObject({
      goal: "Rust basics",
      deadline: "2026-12-31",
      progress: "50%",
      velocity: "0.4 / week",
      tooSlow: true,
      finishEarly: false,
    });
  });

  it("a fast goal sets finishEarly and clears tooSlow", async () => {
    const { state, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: true, data: { 1: [goal({ pace: "fast" })] } },
    });

    await handlers.onTab("tracks");

    expect(state.tracks?.rows[0]?.tooSlow).toBe(false);
    expect(state.trackViews?.[1]).toMatchObject({
      finishEarly: true,
      tooSlow: false,
    });
  });

  it("a refused goals call keeps the track in the list, with no goal", async () => {
    const { state, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: false, error: "gone" },
    });

    await handlers.onTab("tracks");

    expect(state.tracks?.state).toBe("ready");
    expect(state.tracks?.rows).toHaveLength(1);
    expect(state.tracks?.rows[0]?.progress).toBe("");
    expect(state.trackViews?.[1]).toMatchObject({
      goal: "",
      progress: "",
      velocity: "",
    });
  });

  it("create posts a goal only when the form has a goal name or a deadline", async () => {
    const { sendMessage, handlers } = trackPanel({
      "panel:createTrack": { ok: true, data: track(3, "Rust") },
    });
    const { trackCreate } = handlers;
    if (trackCreate === undefined) throw new Error("trackCreate is not built");

    await trackCreate.onCreate({ name: "Rust", goal: "", deadline: "" });
    expect(
      sendMessage.mock.calls.map(([message]) => message.type),
    ).not.toContain("panel:createGoal");

    await trackCreate.onCreate({
      name: "Rust",
      goal: "Ownership",
      deadline: "2026-12-31",
    });
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:createGoal",
      trackId: 3,
      input: { name: "Ownership", deadline: "2026-12-31" },
    });
  });

  it("create with only a deadline names the goal after the track", async () => {
    const { sendMessage, handlers } = trackPanel({
      "panel:createTrack": { ok: true, data: track(3, "Rust") },
    });
    const { trackCreate } = handlers;
    if (trackCreate === undefined) throw new Error("trackCreate is not built");

    await trackCreate.onCreate({
      name: "Rust",
      goal: "  ",
      deadline: "2026-12-31",
    });

    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:createGoal",
      trackId: 3,
      input: { name: "Rust", deadline: "2026-12-31" },
    });
  });

  it("a refused goal call rejects the create, so the form shows its error line", async () => {
    const { handlers } = trackPanel({
      "panel:createTrack": { ok: true, data: track(3, "Rust") },
      "panel:createGoal": { ok: false, error: "refused" },
    });
    const { trackCreate } = handlers;
    if (trackCreate === undefined) throw new Error("trackCreate is not built");

    await expect(
      trackCreate.onCreate({ name: "Rust", goal: "Ownership", deadline: "" }),
    ).rejects.toThrow("refused");
  });

  it("a retry after a refused goal sends only the goal, never a second track", async () => {
    const replies: Record<string, FakeReply> = {
      "panel:createTrack": { ok: true, data: track(3, "Rust") },
      "panel:createGoal": { ok: false, error: "refused" },
    };
    const { sendMessage, handlers } = trackPanel(replies);
    const { trackCreate } = handlers;
    if (trackCreate === undefined) throw new Error("trackCreate is not built");
    const input = { name: "Rust", goal: "Ownership", deadline: "" };

    await expect(trackCreate.onCreate(input)).rejects.toThrow("refused");
    replies["panel:createGoal"] = { ok: true, data: goal() };
    sendMessage.mockClear();
    await trackCreate.onCreate(input);

    const types = sendMessage.mock.calls.map(([message]) => message.type);
    expect(types).not.toContain("panel:createTrack");
    expect(types).toContain("panel:createGoal");
  });

  it("a new track after a refused goal creates its own track", async () => {
    const { sendMessage, handlers } = trackPanel({
      "panel:createTrack": { ok: true, data: track(3, "Rust") },
      "panel:createGoal": { ok: false, error: "refused" },
    });
    const { trackCreate } = handlers;
    if (trackCreate === undefined) throw new Error("trackCreate is not built");

    await expect(
      trackCreate.onCreate({ name: "A", goal: "G", deadline: "" }),
    ).rejects.toThrow("refused");
    handlers.onNewTrack?.();
    sendMessage.mockClear();
    await expect(
      trackCreate.onCreate({ name: "B", goal: "G", deadline: "" }),
    ).rejects.toThrow("refused");

    const types = sendMessage.mock.calls.map(([message]) => message.type);
    expect(types).toContain("panel:createTrack");
  });

  it("opening a detail loads the first goal's sources as dated rows", async () => {
    const source: GoalSource = {
      id: 1,
      goal_id: 7,
      kind: "text",
      label: "Chapter 1",
      body: "",
      added_at: "2026-02-03T10:00:00Z",
    };
    const { sendMessage, state, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
      "panel:goalSources": { ok: true, data: [source] },
    });
    await handlers.onTab("tracks");

    handlers.onOpenTrack?.(1);

    await vi.waitFor(() =>
      expect(state.trackViews?.[1]?.sources).toHaveLength(1),
    );
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:goalSources",
      trackId: 1,
      goalId: 7,
    });
    expect(state.trackViews?.[1]?.sources).toEqual([
      { label: "Chapter 1", added: "2026-02-03" },
    ]);
    expect(state.trackSourcesError).toBeUndefined();
  });

  it("opening a detail draws the detail before its sources request goes out", async () => {
    const { sendMessage, draw, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
      "panel:goalSources": { ok: true, data: [] },
    });
    await handlers.onTab("tracks");
    draw.mockClear();
    sendMessage.mockClear();

    handlers.onOpenTrack?.(1);

    expect(draw.mock.invocationCallOrder[0]).toBeLessThan(
      sendMessage.mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:goalSources",
      trackId: 1,
      goalId: 7,
    });
    await vi.waitFor(() =>
      expect(draw.mock.calls.length).toBeGreaterThanOrEqual(2),
    );
  });

  it("returning to the Tracks tab with a detail open keeps that track's sources", async () => {
    const source: GoalSource = {
      id: 1,
      goal_id: 7,
      kind: "text",
      label: "Chapter 1",
      body: "",
      added_at: "2026-02-03T10:00:00Z",
    };
    const { state, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
      "panel:goalSources": { ok: true, data: [source] },
    });
    await handlers.onTab("tracks");
    handlers.onOpenTrack?.(1);
    await vi.waitFor(() =>
      expect(state.trackViews?.[1]?.sources).toHaveLength(1),
    );

    await handlers.onTab("tracks");

    expect(state.trackScreen).toEqual({ kind: "detail", trackId: 1 });
    expect(state.trackViews?.[1]?.sources).toEqual([
      { label: "Chapter 1", added: "2026-02-03" },
    ]);
  });

  it("a refused sources read marks the detail as failed instead of showing an empty list", async () => {
    const { state, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
      "panel:goalSources": { ok: false, error: "gone" },
    });
    await handlers.onTab("tracks");

    handlers.onOpenTrack?.(1);

    await vi.waitFor(() =>
      expect(state.trackSourcesError).toEqual({ trackId: 1 }),
    );
    expect(state.trackViews?.[1]?.sources).toEqual([]);
  });

  it("a refused track detail Create list shows the refusal message on the status line", async () => {
    const { state, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
      "panel:goalSources": { ok: true, data: [] },
      "panel:createGoalList": { ok: false, error: "duplicate" },
    });
    await handlers.onTab("tracks");
    handlers.onOpenTrack?.(1);
    await vi.waitFor(() => expect(state.trackViews?.[1]?.sources).toEqual([]));

    handlers.trackDetail?.onCreateList();

    await vi.waitFor(() =>
      expect(state.status).toEqual({
        kind: "notice",
        text: userMessage(new Error("duplicate")),
      }),
    );
  });

  it("track detail Create list posts the track's first goal and track name to panel:createGoalList", async () => {
    const { state, sendMessage, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
      "panel:goalSources": { ok: true, data: [] },
      "panel:createGoalList": { ok: true, data: { id: 9 } },
    });
    await handlers.onTab("tracks");
    handlers.onOpenTrack?.(1);
    await vi.waitFor(() => expect(state.trackViews?.[1]?.sources).toEqual([]));

    handlers.trackDetail?.onCreateList();

    const name = state.trackViews?.[1]?.name;
    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "panel:createGoalList",
        trackId: 1,
        goalId: goal().id,
        input: { name: `Missing: ${name}` },
      }),
    );
  });

  it("a refused track detail Create list shows its message on the status line", async () => {
    const { state, handlers } = trackPanel({
      "panel:tracks": { ok: true, data: trackPage },
      "panel:trackGoals": { ok: true, data: { 1: [goal()] } },
      "panel:goalSources": { ok: true, data: [] },
      "panel:createGoalList": {
        ok: false,
        error: "A list with this name exists.",
      },
    });
    await handlers.onTab("tracks");
    handlers.onOpenTrack?.(1);
    await vi.waitFor(() => expect(state.trackViews?.[1]?.sources).toEqual([]));

    handlers.trackDetail?.onCreateList();

    await vi.waitFor(() => expect(state.status.kind).toBe("notice"));
  });
});

describe("panelSend", () => {
  it("throws a CoreHttpError that keeps the core status and code of a refused reply", async () => {
    const api = {
      runtime: {
        sendMessage: vi.fn(() =>
          Promise.resolve({
            ok: false,
            error: "refused",
            status: 409,
            code: "exists",
          }),
        ),
      },
    };

    const failure = await panelSend<void>(api, {
      type: "panel:createCourse",
      title: "Algebra",
    }).then(
      () => undefined,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(CoreHttpError);
    expect(failure).toMatchObject({ status: 409, code: "exists" });
  });
});

describe("match merges on the scan tab", () => {
  const CORE_URL = "http://core.test";
  const QUESTION: MatchQuestion = {
    id: 3,
    from_concept_id: 10,
    to_concept_id: 11,
    answer: "heap",
    quote: "a heap is",
    model: null,
    prompt_version: null,
  };
  const OTHER_QUESTION: MatchQuestion = { ...QUESTION, id: 4, from_concept_id: 12, to_concept_id: 13 };
  const MERGE: MergeReason = {
    id: 7,
    canonical_id: 10,
    merged_id: 11,
    quote: "a heap is a tree",
    model: "local-7b",
    prompt_version: "v1",
    undone: false,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Panel handlers over an open session at CORE_URL, and the state they change. */
  function matchPanel() {
    const api = { runtime: { sendMessage: vi.fn() } } as unknown as PanelChromeLike;
    const state: PanelState = { session: { baseUrl: CORE_URL }, status: { kind: "idle" } };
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
    return { handlers, state };
  }

  it("loads the merges of each open question's concept and renders the undo row", async () => {
    // The concept 12 merge call fails; the concept 10 merge still loads.
    const replies: Record<string, () => Response> = {
      "GET /v1/graph/match/questions": () => new Response(JSON.stringify([QUESTION, OTHER_QUESTION]), { status: 200 }),
      "GET /v1/graph/concepts/10/merges": () => new Response(JSON.stringify([MERGE]), { status: 200 }),
      "GET /v1/graph/concepts/12/merges": () => new Response(null, { status: 404 }),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string, init?: RequestInit) => {
        const key = `${init?.method ?? "GET"} ${new URL(input).pathname}`;
        const reply = replies[key];
        if (reply === undefined) throw new Error(`unexpected request ${key}`);
        return Promise.resolve(reply());
      }),
    );
    const { handlers, state } = matchPanel();

    // onTab does not await the match load: wait for the merges to land.
    await handlers.onTab("scan");
    await vi.waitFor(() => expect(state.mergeReasons).toEqual([MERGE]));

    const tab = renderScanTab(state, handlers);
    const undo = Array.from(tab.querySelectorAll("button")).find((b) => b.textContent === TEXT_MATCH.undo);
    expect(undo).toBeDefined();
  });

  /** Stubs fetch: the one POST answers 204, every GET (the reload) fails, so only the handler's local change shows. Returns the seen requests. */
  function stubPostOnly(post: string): string[] {
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string, init?: RequestInit) => {
        const key = `${init?.method ?? "GET"} ${new URL(input).pathname}`;
        seen.push(key);
        if (key === post) return Promise.resolve(new Response(null, { status: 204 }));
        if (init?.method === undefined || init.method === "GET") return Promise.resolve(new Response(null, { status: 500 }));
        throw new Error(`unexpected request ${key}`);
      }),
    );
    return seen;
  }

  it("sends an undo through the handler to the undo route and marks the merge undone", async () => {
    const seen = stubPostOnly("POST /v1/graph/merges/7/undo");
    const { handlers, state } = matchPanel();
    state.matchQuestions = [QUESTION];
    state.mergeReasons = [MERGE];

    await handlers.onUndoMerge?.(MERGE.id);

    expect(seen).toContain("POST /v1/graph/merges/7/undo");
    expect(state.mergeReasons).toEqual([{ ...MERGE, undone: true }]);
  });
});

describe("graph and scan quiz wiring", () => {
  const CORE_URL = "http://core.test";
  const GRAPH: GraphConceptOut = { id: 5, name: "Heap", trust: "high", contexts: [], edges: [], points: [] };
  const PAGE: ScanPageInfo = { pageKey: "page-1", url: "https://a.example/page", title: "A", text: "text", secretBlocks: 0 };

  /** Panel handlers over a panel whose runtime answers each message with the reply the test names by type. */
  function wiredPanel(replies: Record<string, unknown>) {
    const sendMessage = vi.fn((message: PanelMessage) => {
      const reply = replies[message.type];
      if (reply === undefined) throw new Error(`unexpected message ${message.type}`);
      return Promise.resolve(reply);
    });
    const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
    const state: PanelState = { session: { baseUrl: CORE_URL }, status: { kind: "idle" } };
    const draw = vi.fn();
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
    return { handlers, state, draw, sendMessage };
  }

  it("sends the concept to the background and resolves its graph reply", async () => {
    const { handlers, sendMessage } = wiredPanel({
      "panel:graphConcept": { ok: true, data: GRAPH },
    });

    const graph = await handlers.onGraphConcept?.(5);

    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:graphConcept", conceptId: 5 });
    expect(graph).toEqual(GRAPH);
  });

  it("sets the error status and starts no quiz when no page is open", async () => {
    const { handlers, state, draw, sendMessage } = wiredPanel({
      "panel:scanPage": { ok: false, error: "no page" },
    });

    await handlers.onScanQuiz?.();

    expect(state.status).toEqual({ kind: "error", reason: "failed" });
    expect(state.reviewQuiz).toBeUndefined();
    expect(draw).toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "panel:miniQuiz" }));
  });

  it("loads the mini quiz scoped to the open page", async () => {
    const { handlers, state, sendMessage } = wiredPanel({
      "panel:scanPage": { ok: true, data: PAGE },
      "panel:miniQuiz": { ok: true, data: [] },
    });

    await handlers.onScanQuiz?.();

    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:miniQuiz",
      scope: { kind: "page", pageUrl: PAGE.url },
    });
    expect(state.reviewQuiz).toEqual({ status: "empty", scope: { kind: "page", pageUrl: PAGE.url } });
  });
});

describe("Goals tab poll", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts one course poll timer when the Courses tab loads a queued course", async () => {
    vi.useFakeTimers();
    const queued = { id: 7, title: "Queued", version: 1, state: "queued", concept_ids: [] };
    const api = {
      runtime: {
        sendMessage: vi.fn((message: PanelMessage) =>
          Promise.resolve(
            message.type === "panel:courses" ? { ok: true, data: { items: [queued] } } : { ok: true, data: [] },
          ),
        ),
      },
    } as unknown as PanelChromeLike;
    const state: PanelState = { session: null, status: { kind: "idle" } };
    const poll = coursePoll({ state, reload: () => Promise.resolve(), draw: () => undefined });
    const handlers = buildPanelHandlers({
      api,
      state,
      tokens: {} as unknown as TokenStore,
      draw: () => undefined,
      send: <T>(message: PanelMessage) => panelSend<T>(api, message),
      examMode: {
        handlers: {},
        loadExamMode: () => Promise.resolve(),
        endInFlight: () => false,
      } as unknown as ExamModeWiring,
      startCoursePoll: () => poll.start(),
    });
    await handlers.onTab("tracks");
    expect(vi.getTimerCount()).toBe(1);
    poll.stop();
  });
});

describe("track detail generate course", () => {
  it("generating a course from a track plans its goal's path and leaves the detail", async () => {
    const { sendMessage, state, handlers, draw } = trackPanel({
      "panel:planPath": { ok: true, data: { course_id: 5, lessons: [] } },
    });
    state.trackScreen = { kind: "detail", trackId: 7 };
    state.trackGoalIds = { 7: 3 };
    state.tab = "tracks";
    handlers.trackDetail?.onGenerateCourse();
    await vi.waitFor(() => expect(state.trackScreen).toBeNull());
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:planPath", trackId: 7, goalId: 3 });
    expect(state.coursePath?.courseId).toBe(5);
    expect(state.courseGenerate).toBeFalsy();
    expect(draw).toHaveBeenCalled();
  });
});
