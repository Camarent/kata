// @ts-nocheck
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { ExamResult } from "../src/coreClientTypes";
import type { PanelMessage } from "../src/messages";
import {
  renderPanel,
  type PanelHandlers,
  type PanelState,
} from "../src/sidepanel";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { ExamModeWiring } from "../src/sidepanelExamMode";
import { buildPanelHandlers, panelSend } from "../src/sidepanelHandlers";
import type { TokenStore } from "../src/tokenStore";
import type { SettingsPageHandlers } from "../src/types";
import { SCREENS, type InventoryScreenId } from "../src/ui/panel/screens";

const DESIGN_DOC = "docs/design/extension-ui.md";
const NAV_HEADING = "## Navigation map";

/** Walks up from this test file until the repo root (the folder holding DESIGN_DOC) is found. */
function repoRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (existsSync(join(dir, DESIGN_DOC))) return dir;
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`no ${DESIGN_DOC} above this test`);
    dir = parent;
  }
}

/** The Navigation map section of the design doc: from its heading to the next level-2 heading. */
function navigationMap(): string {
  const text = readFileSync(join(repoRoot(), DESIGN_DOC), "utf8");
  const start = text.indexOf(NAV_HEADING);
  if (start < 0)
    throw new Error(`${DESIGN_DOC} has no "${NAV_HEADING}" section`);
  const rest = text.slice(start + NAV_HEADING.length);
  const next = rest.search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next);
}

/** The bullet line of the map that starts with `section`, for example "Panel screens". */
function mapLine(section: string): string {
  const line = navigationMap()
    .split("\n")
    .find((text) => text.startsWith(`- ${section}:`));
  if (line === undefined)
    throw new Error(`navigation map has no "${section}" bullet`);
  return line;
}

/**
 * The labels a map bullet lists, read from the doc: text after the colon, split on commas and " and ",
 * the "(with ...)" part of an item read as its own labels, the trailing dot dropped.
 */
function mapLabels(section: string): string[] {
  const line = mapLine(section);
  const body = line
    .slice(line.indexOf(":") + 1)
    .trim()
    .replace(/\.$/, "");
  return body
    .replace(/\s*\((?:with )?([^)]*)\)/g, ", $1")
    .split(/,| and /)
    .map((label) => label.trim())
    .filter((label) => label !== "");
}

/**
 * Doc label of each panel screen and settings page, the map bullet it is listed on, and the
 * inventory id it is drawn by.
 */
const MAPPED_SCREENS: ReadonlyArray<
  readonly [string, string, InventoryScreenId]
> = [
  ["Today", "Panel screens", "today"],
  ["This page", "Panel screens", "scan-tab"],
  ["Goals", "Panel screens", "tracks-tab"],
  ["courses", "Panel screens", "courses-tab"],
  ["Library", "Panel screens", "review"],
  ["lists", "Panel screens", "list-detail"],
  ["concept tree", "Panel screens", "review"],
  ["Course preview", "Panel screens", "course-page"],
  ["Generate course", "Panel screens", "course-generate"],
  ["Track progress", "Panel screens", "track-detail"],
  ["Settings", "Panel screens", "settings-home"],
  ["connection", "Settings pages", "settings-connection"],
  ["sign-out", "Settings pages", "signout-confirm"],
  ["auto-scan sites", "Settings pages", "settings-sites"],
  ["jokes", "Settings pages", "settings-jokes"],
  ["appearance", "Settings pages", "settings-appearance"],
  ["ignore list", "Settings pages", "ignored-list"],
];

/**
 * Screens the panel does not open yet: no PanelHandlers key opens them. A screen is listed here
 * until its opener exists; the test below fails when an entry gets an opener, so the list stays exact.
 * Every mapped screen is mounted now, so the set is empty.
 */
const NOT_MOUNTED: ReadonlySet<InventoryScreenId> = new Set<InventoryScreenId>(
  [],
);

/**
 * The PanelHandlers key that opens each mounted screen. This file is @ts-nocheck, so the type
 * annotation is not checked at compile time. A key removed from PanelHandlers is caught at run time
 * by the "opens every mounted screen" test below, which checks each opener against the handler keys.
 */
const OPENER: Partial<Record<InventoryScreenId, keyof PanelHandlers>> = {
  today: "onTab",
  "scan-tab": "onTab",
  "tracks-tab": "onTab",
  "courses-tab": "onTab",
  review: "onReview",
  "list-detail": "onOpenList",
  "course-page": "onOpenCourse",
  "course-generate": "onOpenGenerate",
  "track-detail": "onOpenTrack",
  "settings-home": "onTab",
  "settings-connection": "onOpenSettingsPage",
  "settings-sites": "onOpenSettingsPage",
  "settings-jokes": "onOpenSettingsPage",
  "settings-appearance": "onOpenSettingsPage",
  "ignored-list": "onOpenSettingsPage",
  "signout-confirm": "settingsPages",
};

describe("navigation map", () => {
  it("lists every mapped screen on its own map bullet", () => {
    for (const [label, section] of MAPPED_SCREENS) {
      expect(new RegExp(`\\b${label}\\b`).test(mapLine(section)), label).toBe(
        true,
      );
    }
  });

  it("gives every label on a map bullet a MAPPED_SCREENS row with a SCREENS key", () => {
    for (const section of ["Panel screens", "Settings pages"]) {
      for (const label of mapLabels(section)) {
        const row = MAPPED_SCREENS.find(
          ([rowLabel, rowSection]) =>
            rowLabel === label && rowSection === section,
        );
        expect(row, `${section}: ${label}`).toBeDefined();
        expect(Object.keys(SCREENS), label).toContain(row?.[2]);
      }
    }
  });

  it("maps every listed screen to a key of SCREENS", () => {
    for (const [label, , id] of MAPPED_SCREENS) {
      expect(Object.keys(SCREENS), label).toContain(id);
    }
  });

  it("opens every mounted screen from a PanelHandlers handler", () => {
    // The keys come from the handlers buildPanelHandlers returns, so a removed key fails here at run time.
    const keys = Object.keys(wire(baseState()).handlers);
    for (const [label, , id] of MAPPED_SCREENS) {
      if (NOT_MOUNTED.has(id)) continue;
      const opener = OPENER[id];
      expect(opener, label).toBeDefined();
      expect(keys, label).toContain(opener);
    }
  });

  it("gives no opener to a screen the panel does not mount yet", () => {
    for (const id of NOT_MOUNTED) {
      expect(OPENER[id], id).toBeUndefined();
    }
  });
});

const session = { baseUrl: "http://localhost:8000", token: "t" };

/**
 * Real handlers from buildPanelHandlers over `state`. The fakes only satisfy its deps; the sub-screen
 * tests below never reach the backend. Clicking a Back control then changes `state` through production code.
 */
function wire(state: PanelState): {
  api: PanelChromeLike;
  handlers: PanelHandlers;
} {
  const api = {
    runtime: { sendMessage: vi.fn() },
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
  return { api, handlers };
}

function panelHandlers(overrides: Partial<PanelHandlers>): PanelHandlers {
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
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    ...overrides,
  };
}

function settingsPageHandlers(onBack: () => void): SettingsPageHandlers {
  return {
    open: vi.fn(() => Promise.resolve()),
    onRemoveSite: vi.fn(() => Promise.resolve()),
    onAddSite: vi.fn(() => Promise.resolve()),
    onToggleJokes: vi.fn(() => Promise.resolve()),
    onJokeInterval: vi.fn(() => Promise.resolve()),
    onTheme: vi.fn(() => Promise.resolve()),
    onSignOutOpen: vi.fn(),
    onSignOutCancel: vi.fn(),
    onSignOutConfirm: vi.fn(() => Promise.resolve()),
    onBack,
  };
}

/** A stored exam result with three concepts, one of them still awaiting confirmation. */
const EXAM_RESULT: ExamResult = {
  id: 7,
  origin: "web",
  taken_at: "2026-11-26T10:00:00Z",
  passed: true,
  score: 0.8,
  status: "pending",
  concepts: [
    { concept_id: 1, correct: true, confirmed: false },
    { concept_id: 2, correct: true, confirmed: true },
    { concept_id: 3, correct: false, confirmed: false },
  ],
};

/** Base panel state with no rows and an idle status; each test adds its screen. */
const base = {
  session,
  status: { kind: "idle" as const },
  ignored: [],
};

function baseState(): PanelState {
  return { ...base, status: { kind: "idle" } };
}

/** Draws the panel in `state`, clicks the Back control matched by `selector`, and removes the panel. */
function clickBack(
  state: PanelState,
  handlers: PanelHandlers,
  selector: string,
): void {
  const root = document.createElement("main");
  document.body.append(root);
  try {
    renderPanel(root, state, handlers);
    const back = root.querySelector<HTMLElement>(selector);
    if (back === null) throw new Error(`no Back control ${selector}`);
    back.click();
  } finally {
    root.remove();
  }
}

describe("sub-screens have a way back", () => {
  it("returns to the settings home from every store-backed settings page", () => {
    const root = document.createElement("main");
    document.body.append(root);
    try {
      const settings = {
        sites: [],
        jokesEnabled: true,
        jokeIntervalHours: 2,
        theme: "system" as const,
      };
      for (const page of [
        "connection",
        "sites",
        "jokes",
        "appearance",
      ] as const) {
        const onBack = vi.fn();
        const state: PanelState = {
          session,
          status: { kind: "idle" },
          tab: "settings",
          ignored: [],
          settings,
          settingsPage: page,
        };
        renderPanel(
          root,
          state,
          panelHandlers({ settingsPages: settingsPageHandlers(onBack) }),
        );
        const back = root.querySelector<HTMLElement>(".back");
        if (back === null)
          throw new Error(`no Back control on settings page ${page}`);
        back.click();
        expect(onBack, page).toHaveBeenCalledTimes(1);
        root.replaceChildren();
      }
    } finally {
      root.remove();
    }
  });

  it("returns to the settings home from the ignore list and the cloud key page", () => {
    const root = document.createElement("main");
    document.body.append(root);
    try {
      const onIgnoredBack = vi.fn();
      const ignored: PanelState = {
        session,
        status: { kind: "idle" },
        tab: "settings",
        ignored: [],
        settingsPage: "ignored",
      };
      renderPanel(
        root,
        ignored,
        panelHandlers({
          ignoredList: {
            onRestore: vi.fn(),
            onUndo: vi.fn(),
            onBack: onIgnoredBack,
          },
        }),
      );
      root.querySelector<HTMLElement>(".back")?.click();
      expect(onIgnoredBack).toHaveBeenCalledTimes(1);

      const onCloudKeyBack = vi.fn();
      root.replaceChildren();
      const cloudKey: PanelState = { ...ignored, settingsPage: "cloudKey" };
      const cloudKeyHandlers = {
        onOpen: vi.fn(),
        onSave: vi.fn(),
        onDelete: vi.fn(),
        onEngineOrder: vi.fn(),
        onBack: onCloudKeyBack,
        levelLists: { onSave: vi.fn(), onTest: vi.fn() },
      };
      renderPanel(
        root,
        cloudKey,
        panelHandlers({ cloudKey: cloudKeyHandlers }),
      );
      root.querySelector<HTMLElement>(".cloud-setup-back")?.click();
      expect(onCloudKeyBack).toHaveBeenCalledTimes(1);
    } finally {
      root.remove();
    }
  });

  it("returns to the Goals list from the course page", () => {
    const state: PanelState = {
      ...baseState(),
      tab: "tracks",
      coursePage: { title: "Algebra", version: 2 },
    };
    const { handlers } = wire(state);
    clickBack(state, handlers, ".course-page button");
    expect(state.coursePage).toBeNull();
  });

  it("returns to the Goals tab from the generate-course screen", () => {
    const state: PanelState = {
      ...baseState(),
      tab: "tracks",
      courseGenerate: true,
    };
    const { handlers } = wire(state);
    clickBack(state, handlers, '.course-generate button[type="button"]');
    expect(state.courseGenerate).toBe(false);
  });

  it("returns to the Tracks list from the track detail", () => {
    const state: PanelState = {
      ...baseState(),
      tab: "tracks",
      trackScreen: { kind: "detail", trackId: 3 },
    };
    const { handlers } = wire(state);
    clickBack(state, handlers, ".track-detail .back");
    expect(state.trackScreen).toBeNull();
  });

  it("returns from the exam result without marking anything", () => {
    const state: PanelState = {
      ...baseState(),
      tab: "settings",
      examScreen: { kind: "result", result: EXAM_RESULT },
    };
    const { api, handlers } = wire(state);
    clickBack(state, handlers, ".exam-result .back");
    expect(state.examScreen).toBeNull();
    expect(api.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it("returns to the Library tab from the list detail the panel mounts", () => {
    const state: PanelState = {
      ...baseState(),
      tab: "review",
      listScreen: { name: "Week 1" },
    };
    const { handlers } = wire(state);
    clickBack(state, handlers, ".list-detail .back");
    expect(state.listScreen).toBeNull();
  });

  it("cancels the sign-out confirm back to the connection page", () => {
    const onSignOutCancel = vi.fn();
    clickBack(
      {
        ...base,
        tab: "settings",
        settingsPage: "connection",
        signOutConfirm: { failed: false },
        settings: {
          sites: [],
          jokesEnabled: true,
          jokeIntervalHours: 2,
          theme: "system",
        },
      },
      panelHandlers({
        settingsPages: { ...settingsPageHandlers(vi.fn()), onSignOutCancel },
      }),
      ".cancel-sign-out",
    );
    expect(onSignOutCancel).toHaveBeenCalledTimes(1);
  });
});
