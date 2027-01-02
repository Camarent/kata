import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers, type PanelState } from "../src/sidepanel";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { h } from "preact";
import { useLayoutEffect } from "preact/hooks";
import { drawInScope, keptElement, syncChildren } from "../src/ui/jsx/keptHosts";
import { mountPreact } from "../src/ui/jsx/mount";
import { renderQuizEnd, type QuizEndActions } from "../src/ui/panel/quizEnd";
import { fakePathHandlers } from "./helpers/pathHandlersFake";

const session = { baseUrl: "http://localhost:8000", token: "t" };

function handlers(): PanelHandlers {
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
  };
}

type TabName = "scan" | "review" | "tracks" | "settings";

/** The screen root each tab draws under the tab bar. */
const TAB_SCREENS: Record<TabName, string> = {
  scan: ".scan-tab",
  review: ".review-toolbar",
  tracks: ".tracks-tab",
  settings: ".settings-tab",
};

const TABS = Object.keys(TAB_SCREENS) as TabName[];

function stateFor(tab: TabName): PanelState {
  const base: PanelState = { session, status: { kind: "idle" } };
  if (tab === "scan") return { ...base, tab: "scan" };
  if (tab === "review") {
    return { ...base, tab: "review", review: [{ conceptId: 1, label: "Recursion", state: null, evidence: "" }] };
  }
  if (tab === "tracks") return { ...base, tab: "tracks", tracks: { state: "loading", rows: [], sort: "name" } };
  return {
    ...base,
    tab: "settings",
    ignored: [],
    settings: { sites: [], jokesEnabled: true, jokeIntervalHours: 2, theme: "system" },
  };
}

/** Lets Preact mount the screens it draws on a later tick before the DOM is read. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("panel draw", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  // Settings is not a tab of the bar: it opens from the panel header, so only the four bar tabs are marked.
  it.each(TABS.filter((tab) => tab !== "settings"))("marks the %s tab as the current tab", (tab) => {
    renderPanel(root, stateFor(tab), handlers());

    expect(root.querySelector(`.tab-${tab}[aria-current="page"]`)).not.toBeNull();
  });

  it.each(TABS)("draws the %s tab screen into the root", async (tab) => {
    renderPanel(root, stateFor(tab), handlers());
    await settle();

    expect(root.innerHTML).toMatchSnapshot();
    expect(root.querySelector(TAB_SCREENS[tab])).not.toBeNull();
  });

  it.each(TABS)("draws only the %s tab screen", async (tab) => {
    renderPanel(root, stateFor(tab), handlers());
    await settle();

    for (const other of TABS) {
      if (other === tab) continue;
      expect(root.querySelector(TAB_SCREENS[other]), `${other} screen drawn on ${tab} tab`).toBeNull();
    }
  });

  it("replaces the previous draw instead of appending to it", () => {
    renderPanel(root, stateFor("scan"), handlers());
    renderPanel(root, stateFor("scan"), handlers());

    expect(root.querySelectorAll(".scan-tab")).toHaveLength(1);
  });
});

describe("signed-out screen across a panel redraw", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("keeps the sign-in form and the typed URL after the panel redraws", async () => {
    const state: PanelState = { session: null, status: { kind: "error", reason: "auth" } };
    renderPanel(root, state, handlers());
    await settle();
    root.querySelector<HTMLElement>("wa-button.signed-out-sign-in")?.click();
    await settle();
    const url = root.querySelector<HTMLInputElement>("form.signin wa-input");
    if (url === null) throw new Error("no sign-in form on the screen");
    url.value = "https://kata.example.org";

    renderPanel(root, state, handlers());
    await settle();

    expect(root.querySelector<HTMLInputElement>("form.signin wa-input")?.value).toBe("https://kata.example.org");
  });

  it("keeps the edited URL when the form redraws after a rejected submit", async () => {
    const rejecting = handlers();
    vi.mocked(rejecting.onSignIn).mockRejectedValue(new Error("refused"));
    const state: PanelState = { session: null, status: { kind: "idle" } };
    renderPanel(root, state, rejecting);
    await settle();
    root.querySelector<HTMLElement>("wa-button.signed-out-sign-in")?.click();
    await settle();
    const form = root.querySelector<HTMLFormElement>("form.signin");
    const url = root.querySelector<HTMLInputElement>("form.signin wa-input");
    if (form === null || url === null) throw new Error("no sign-in form on the screen");
    url.value = "https://a.example";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await settle();
    state.pendingUrl = "https://a.example";
    url.value = "https://b.example";

    renderPanel(root, state, rejecting);
    await settle();

    expect(root.querySelector<HTMLInputElement>("form.signin wa-input")?.value).toBe("https://b.example");
  });
});

describe("transcript screen across a panel redraw", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown, status = 200): Response =>
        new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (init?.method === "POST" && url.endsWith("/v1/study/transcripts")) return json({ job_id: 11 });
      if (url.includes("/v1/study/transcripts/11")) {
        return json({
          job_id: 11,
          status: "done",
          offers: [{
            concept_id: null, concept_name: "Photosynthesis", offer_id: 7,
            status: "pending", transcript_id: 3, why: "Core of the plant energy lesson.",
          }],
        });
      }
      return json({}, 404);
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    root.remove();
  });

  it("keeps the offer rows after the panel redraws", async () => {
    const state: PanelState = { ...stateFor("settings"), settingsPage: "transcripts" };
    renderPanel(root, state, handlers());
    await settle();
    const area = root.querySelector<HTMLTextAreaElement>("textarea.transcript-text");
    if (area === null) throw new Error("no transcript box on the screen");
    area.value = "Lesson text.";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    root.querySelector<HTMLButtonElement>("button.transcript-send")?.click();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(root.querySelector(".transcript-offer")).not.toBeNull();

    renderPanel(root, state, handlers());
    await settle();

    expect(root.querySelector(".transcript-offer strong")?.textContent).toBe("Photosynthesis");
  });
});

describe("ref-mounted review controls across panel redraws", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("keeps the review state menu and the sort control after three redraws", async () => {
    const state = stateFor("review");
    for (let draw = 0; draw < 3; draw += 1) {
      renderPanel(root, state, handlers());
      await settle();

      expect(root.querySelector(".review-menu .state-button"), `review menu after draw ${draw + 1}`).not.toBeNull();
      expect(root.querySelector(".sort-row select"), `sort control after draw ${draw + 1}`).not.toBeNull();
    }
  });
});

describe("ref-mounted quiz end controls across panel redraws", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  // No PanelState leads to the quiz end screen, so this draws it through the two calls renderPanel makes.
  it("keeps the concept state menu after three redraws", async () => {
    const actions: QuizEndActions = {
      onSet: vi.fn(async () => {}),
      onAddToList: vi.fn(),
      onSummary: vi.fn(),
      onDone: vi.fn(),
    };
    const concepts = [{ id: 1, label: "Recursion", synced: true }];
    for (let draw = 0; draw < 3; draw += 1) {
      drawInScope(root, "quiz-end", () => syncChildren(root, [renderQuizEnd({ concepts }, actions)]));
      await settle();

      expect(root.querySelector(".states .state-button"), `state menu after draw ${draw + 1}`).not.toBeNull();
    }
  });
});

describe("component dropped from a kept wrapper across draws", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("runs the effect cleanup of a component no longer drawn while its kept wrapper stays in place", async () => {
    const cleanup = vi.fn();
    const Poll = (): ReturnType<typeof h> => {
      useLayoutEffect(() => () => cleanup(), []);
      return h("p", null, "poll");
    };
    // The wrapper is kept across draws and the poll host sits inside it, so the host stays connected when the poll is dropped.
    const drawPoll = (withPoll: boolean): void => {
      drawInScope(root, "poll-screen", () => {
        const slot = keptElement("slot", () => document.createElement("div"));
        if (withPoll && slot.childElementCount === 0) slot.append(mountPreact(Poll, {}));
        syncChildren(root, [slot]);
      });
    };
    drawPoll(true);
    await settle();
    expect(root.querySelector("p")).not.toBeNull();

    drawPoll(false);
    await settle();

    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
