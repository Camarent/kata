import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers } from "../src/sidepanel";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import type { PanelState } from "../src/sidepanelState";
import type { ModelhostResult } from "../src/messages";
import type { LocalModelView } from "../src/ui/panel/LocalModelForm";
import { EMPTY_CLOUD_SETUPS_VIEW } from "../src/sidepanelCloudSetups";
import type { ExamImportConfirmProps } from "../src/ui/panel/examImportConfirm";
import { fakePathHandlers } from "./helpers/pathHandlersFake";

const session = { baseUrl: "http://localhost:8000", token: "t" };

/** Every panel handler as a spy, with the settings pages, quiz source add and exam handlers the screens need. */
function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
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
    settingsPages: {
      open: vi.fn(async () => {}),
      onRemoveSite: vi.fn(async () => {}),
      onAddSite: vi.fn(async () => {}),
      onToggleJokes: vi.fn(async () => {}),
      onJokeInterval: vi.fn(async () => {}),
      onTheme: vi.fn(async () => {}),
      onSignOutOpen: vi.fn(),
      onSignOutCancel: vi.fn(),
      onSignOutConfirm: vi.fn(async () => {}),
      onChangeServer: vi.fn(),
      onDisconnect: vi.fn(),
      onBack: vi.fn(),
    },
    quizSourceAdd: { setAddress: vi.fn(), refuse: vi.fn(), add: vi.fn(async () => {}) },
    cloudKey: {
      onOpen: vi.fn(async () => {}),
      onSave: vi.fn(async () => true),
      onDelete: vi.fn(async () => {}),
      onEngineOrder: vi.fn(),
      onBack: vi.fn(),
      levelLists: { onSave: vi.fn(), onTest: vi.fn() },
    },
    localModel: { onSave: vi.fn(async () => {}), onCheck: vi.fn(async () => {}) },
    examEntry: { onSave: vi.fn(async () => {}), onCancel: vi.fn() },
    examModeResult: { onSave: vi.fn(async () => {}), onDone: vi.fn() },
    examModeImport: { onFile: vi.fn(), onKeep: vi.fn(), onConfirm: vi.fn(), onCancel: vi.fn() },
    ...overrides,
  };
}

const localModel: LocalModelView = {
  settings: { scheme: "http", host: "127.0.0.1", port: 11434, models: {} },
  probe: null,
};

/** Each test draws the Models page, the transcripts page or a settings page, then redraws it with a new status. */
const modelsState = (): PanelState => ({
  session,
  status: { kind: "idle" },
  tab: "settings",
  settingsPage: "models",
  localModel,
});

/** The Settings tab with an exam screen open: the settings home is not drawn under it. */
const examState = (examScreen: PanelState["examScreen"]): PanelState => ({
  ...modelsState(),
  settingsPage: null,
  examScreen,
});

/** A JSON response for the core client's fetch calls. */
function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

describe("settings and models screens survive a redraw", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    // A signed-out draw drops every kept host, so no screen of this test keeps polling into the next one.
    renderPanel(root, { session: null, status: { kind: "idle" } }, handlers());
    root.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the modelhost result text shown after a redraw while the job ran", async () => {
    const state = modelsState();
    let finish: (value: ModelhostResult) => void = () => {};
    const onModelhost = vi.fn(
      () => new Promise<ModelhostResult>((resolve) => { finish = resolve; }),
    );
    const panel = handlers({ onModelhost });
    renderPanel(root, state, panel);
    root.querySelector<HTMLButtonElement>(".modelhost-use")?.click();

    renderPanel(root, { ...state, status: { kind: "scanning" } }, panel);
    finish({ ok: true, text: "model result text" });

    await vi.waitFor(() => {
      expect(root.querySelector(".modelhost-text")?.textContent).toBe("model result text");
    });
  });

  it("keeps the transcript textarea and the job offers across a redraw", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") return jsonResponse({ job_id: 7 });
      return jsonResponse({ status: "done", offers: [{ offer_id: 1, text: "offer one" }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const state: PanelState = { ...modelsState(), settingsPage: "transcripts" };
    const panel = handlers();
    renderPanel(root, state, panel);
    const box = root.querySelector<HTMLTextAreaElement>("textarea.transcript-text");
    if (box === null) throw new Error("transcript textarea missing");
    box.value = "typed transcript";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve));
    root.querySelector<HTMLButtonElement>(".transcript-send")?.click();
    await vi.waitFor(() => {
      expect(root.querySelectorAll(".transcript-offer")).toHaveLength(1);
    });

    vi.useFakeTimers();
    const calls = fetchMock.mock.calls.length;
    renderPanel(root, { ...state, status: { kind: "scanning" } }, panel);
    await vi.advanceTimersByTimeAsync(1000);

    // The redraw does not restart the poll of the finished job.
    expect(fetchMock.mock.calls).toHaveLength(calls);
    expect(root.querySelector("textarea.transcript-text")).toBe(box);
    expect(box.value).toBe("typed transcript");
    expect(root.querySelectorAll(".transcript-offer")).toHaveLength(1);
  });

  it("stops polling a transcript job when the transcripts page is left", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") return jsonResponse({ job_id: 7 });
      return jsonResponse({ status: "pending", offers: [] });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.useFakeTimers();
    const polls = (): number =>
      fetchMock.mock.calls.filter(([, init]) => init?.method !== "POST").length;
    const state: PanelState = { ...modelsState(), settingsPage: "transcripts" };
    const panel = handlers();
    renderPanel(root, state, panel);
    const box = root.querySelector<HTMLTextAreaElement>("textarea.transcript-text");
    if (box === null) throw new Error("transcript textarea missing");
    box.value = "typed transcript";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(100);
    root.querySelector<HTMLButtonElement>(".transcript-send")?.click();
    // The send queued the job and its first poll ran.
    await vi.waitFor(() => {
      expect(polls()).toBeGreaterThanOrEqual(1);
    });
    const before = polls();

    // Leaving the transcripts page drops and unmounts its host, so the pending job is not polled again.
    renderPanel(root, { ...state, settingsPage: null }, panel);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(polls()).toBe(before);
  });

  it("keeps the cloud setup form's address input node, typed value and focus across a redraw", async () => {
    const state: PanelState = { ...modelsState(), settingsPage: "cloudKey", cloudSetups: EMPTY_CLOUD_SETUPS_VIEW };
    const panel = handlers();
    renderPanel(root, state, panel);
    root.querySelector<HTMLButtonElement>("button.cloud-setup-add")?.click();
    await vi.waitFor(() => expect(root.querySelector("input.cloud-setup-base-url")).not.toBeNull());
    const address = root.querySelector<HTMLInputElement>("input.cloud-setup-base-url");
    if (address === null) throw new Error("cloud setup address input missing");
    address.focus();
    address.value = "https://typed.example.test";
    address.dispatchEvent(new Event("input", { bubbles: true }));

    renderPanel(root, { ...state, status: { kind: "scanning" } }, panel);

    const again = root.querySelector<HTMLInputElement>("input.cloud-setup-base-url");
    expect(again).toBe(address);
    expect(again?.value).toBe("https://typed.example.test");
    expect(document.activeElement).toBe(address);
  });

  it("keeps the local model host input's node, typed value and focus across a redraw", () => {
    const state = modelsState();
    const panel = handlers();
    renderPanel(root, state, panel);
    const host = root.querySelector<HTMLInputElement>("input.local-model-host-input");
    if (host === null) throw new Error("local model host input missing");
    host.focus();
    host.value = "10.0.0.5";
    host.dispatchEvent(new Event("input", { bubbles: true }));

    renderPanel(root, { ...state, status: { kind: "scanning" } }, panel);

    const again = root.querySelector<HTMLInputElement>("input.local-model-host-input");
    expect(again).toBe(host);
    expect(again?.value).toBe("10.0.0.5");
    expect(document.activeElement).toBe(host);
  });

  it("keeps the local model port input's node, changed value and focus across a redraw", () => {
    const state = modelsState();
    const panel = handlers();
    renderPanel(root, state, panel);
    const port = root.querySelector<HTMLInputElement>("input.local-model-port-input");
    if (port === null) throw new Error("local model port input missing");
    port.focus();
    port.value = "11435";
    port.dispatchEvent(new Event("change", { bubbles: true }));

    renderPanel(root, { ...state, status: { kind: "scanning" } }, panel);

    const again = root.querySelector<HTMLInputElement>("input.local-model-port-input");
    expect(again).toBe(port);
    expect(again?.value).toBe("11435");
    expect(document.activeElement).toBe(port);
  });

  it("keeps the jokes interval select's node and changed value across a redraw", () => {
    const state: PanelState = {
      ...modelsState(),
      settingsPage: "jokes",
      settings: { jokesEnabled: true, jokeIntervalHours: 2, sites: [], theme: "light" },
    };
    renderPanel(root, state, handlers());
    const select = root.querySelector<HTMLSelectElement>("select.interval-select");
    if (select === null) throw new Error("interval select missing");
    select.focus();
    select.value = "4";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    // The change is saved: the next draw carries the new interval, as the panel does after onJokeInterval.
    const saved: PanelState = {
      ...state,
      settings: { jokesEnabled: true, jokeIntervalHours: 4, sites: [], theme: "light" },
    };
    renderPanel(root, saved, handlers());

    renderPanel(root, { ...saved, status: { kind: "scanning" } }, handlers());

    const again = root.querySelector<HTMLSelectElement>("select.interval-select");
    expect(again).toBe(select);
    expect(again?.value).toBe("4");
    expect(document.activeElement).toBe(select);
  });

  it("keeps the jokes source select's node and value across a redraw", () => {
    const state: PanelState = {
      ...modelsState(),
      settingsPage: "jokes",
      settings: { jokesEnabled: true, jokeIntervalHours: 2, sites: [], theme: "light" },
    };
    renderPanel(root, state, handlers());
    const select = root.querySelector<HTMLSelectElement>("select.source-select");
    if (select === null) throw new Error("source select missing");
    const enabled = select.options[0]?.value;
    if (enabled === undefined) throw new Error("source select has no option");
    select.focus();
    select.value = enabled;
    select.dispatchEvent(new Event("change", { bubbles: true }));

    renderPanel(root, { ...state, status: { kind: "scanning" } }, handlers());

    const again = root.querySelector<HTMLSelectElement>("select.source-select");
    expect(again).toBe(select);
    expect(again?.value).toBe(enabled);
    expect(document.activeElement).toBe(select);
  });

  it("keeps the allowlist address input's node and typed text across a redraw", () => {
    const quizSourceAdd = { address: "", busy: false, notice: null };
    const state: PanelState = {
      ...modelsState(),
      settingsPage: "allowlist",
      allowlist: [],
      quizSourceAdd,
    };
    // The panel keeps the typed address in its add object: the setter stores it, as the real handler does.
    const panel = handlers({
      quizSourceAdd: {
        setAddress: (address: string) => {
          quizSourceAdd.address = address;
        },
        refuse: vi.fn(),
        add: vi.fn(async () => {}),
      },
    });
    renderPanel(root, state, panel);
    const address = root.querySelector<HTMLInputElement>("input.quiz-source-address");
    if (address === null) throw new Error("address input missing");
    address.focus();
    address.value = "https://typed.example";
    address.dispatchEvent(new Event("input", { bubbles: true }));

    renderPanel(root, { ...state, status: { kind: "scanning" } }, panel);

    const again = root.querySelector<HTMLInputElement>("input.quiz-source-address");
    expect(again).toBe(address);
    expect(again?.value).toBe("https://typed.example");
    expect(quizSourceAdd.address).toBe("https://typed.example");
    expect(document.activeElement).toBe(address);
  });

  it("keeps the exam entry score input's node and typed value across a redraw", () => {
    const state = examState({ kind: "entry", failed: false });
    const panel = handlers();
    renderPanel(root, state, panel);
    const score = root.querySelector<HTMLInputElement>("input[name=score]");
    if (score === null) throw new Error("exam entry score input missing");
    score.focus();
    score.value = "85";
    score.dispatchEvent(new Event("input", { bubbles: true }));

    renderPanel(root, { ...state, status: { kind: "scanning" } }, panel);

    const again = root.querySelector<HTMLInputElement>("input[name=score]");
    expect(again).toBe(score);
    expect(again?.value).toBe("85");
    expect(document.activeElement).toBe(score);
  });

  it("keeps the exam-mode result score input's node and typed value across a redraw", () => {
    const result = {
      topics: [{ id: 1, name: "Algebra", picked: false }],
      weakPoints: [],
      score: "",
      resultDate: "",
      passed: null,
      notAnalysed: 0,
    };
    const state = examState({ kind: "em-result", result });
    const panel = handlers();
    renderPanel(root, state, panel);
    const score = root.querySelector<HTMLInputElement>("input[name=score]");
    if (score === null) throw new Error("exam-mode score input missing");
    score.focus();
    score.value = "77";
    score.dispatchEvent(new Event("input", { bubbles: true }));

    renderPanel(root, { ...state, status: { kind: "scanning" } }, panel);

    const again = root.querySelector<HTMLInputElement>("input[name=score]");
    expect(again).toBe(score);
    expect(again?.value).toBe("77");
    expect(document.activeElement).toBe(score);
  });

  it("keeps the exam import keep checkbox's node, changed state and focus across a redraw", () => {
    const view: Extract<ExamImportConfirmProps, { kind: "ready" }> = {
      kind: "ready",
      title: "Exam import",
      questions: [
        { position: 1, question: "Question one", choices: ["a", "b"], answer: "a", picked: "a", correct: true, kept: true },
      ],
      concepts: [],
    };
    const state = examState({ kind: "em-import", view });
    const panel = handlers();
    renderPanel(root, state, panel);
    const keep = root.querySelector<HTMLInputElement>(".em-import-keep input[type=checkbox]");
    if (keep === null) throw new Error("exam import keep checkbox missing");
    keep.focus();
    keep.checked = false;
    keep.dispatchEvent(new Event("change", { bubbles: true }));
    // The untick is saved: the next draw carries the new kept state, as the panel does after onKeep.
    const saved = examState({
      kind: "em-import",
      view: { ...view, questions: [{ ...view.questions[0], kept: false }] },
    });
    renderPanel(root, saved, panel);

    renderPanel(root, { ...saved, status: { kind: "scanning" } }, panel);

    const again = root.querySelector<HTMLInputElement>(".em-import-keep input[type=checkbox]");
    expect(again).toBe(keep);
    expect(again?.checked).toBe(false);
    expect(document.activeElement).toBe(keep);
  });
});
