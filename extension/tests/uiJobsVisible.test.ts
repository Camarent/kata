import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  renderPanel,
  type PanelHandlers,
  type PanelState,
} from "../src/sidepanel";
import type { PanelReply } from "../src/messages";
import { scanHandlers } from "../src/sidepanelScan";
import { trackHandlers } from "../src/sidepanelTracks";
import { JOBS_LINE_TEXT } from "../src/ui/panel/jobsLine";
import { SCAN_RESULTS_TEXT } from "../src/ui/strings";
import type { PanelTab } from "../src/types";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { fakePathHandlers } from "./helpers/pathHandlersFake";
import type { TrackTreeInput } from "../src/trackTree";

const session = { baseUrl: "http://localhost:8000", token: "t" };

/** A source that reads as one concept, so the confirm screen has a concept to add. */
const ONE_CONCEPT: TrackTreeInput[] = [
  { id: 1, label: "Ownership", topic: "Memory", area: "Rust" },
];
const readOneConcept = () => Promise.resolve(ONE_CONCEPT);

/** Submits the add-source text and presses Add to track on the confirm screen that opens. */
async function submitAndConfirm(
  track: ReturnType<typeof trackHandlers>,
  state: PanelState,
): Promise<void> {
  track.sourceAdd?.onAddSource("some text");
  await vi.waitFor(() =>
    expect(state.trackScreen?.kind).toBe("source-confirm"),
  );
  track.sourceConfirm?.onAddToTrack();
}

/** Every control the panel draws that a job could disable: plain buttons, Web Awesome buttons and tabs. */
const CONTROL_SELECTOR = "button, wa-button, wa-tab";

/** Every panel handler as a spy; overrides replace single ones. */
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
    onRetry: vi.fn(async () => {}),
    onShowQueue: vi.fn(),
    onCloseQueue: vi.fn(),
    ...overrides,
  };
}

/** The panel tabs the jobs line must reach from every one of them. */
const TABS: readonly PanelTab[] = [
  "scan",
  "tracks",
  "review",
  "settings",
];

/** The controls of root that carry the disabled attribute. */
function disabledControls(root: HTMLElement): Element[] {
  return [...root.querySelectorAll(CONTROL_SELECTOR)].filter((control) =>
    control.hasAttribute("disabled"),
  );
}

describe("background jobs line", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("a running scan shows one jobs line on every other tab, and its Open link opens the Scan tab", () => {
    for (const tab of TABS.filter((other) => other !== "scan")) {
      const onTab = vi.fn();
      const state: PanelState = {
        session,
        status: { kind: "scanning" },
        scan: { running: true, chunks: [] },
        tab,
      };
      renderPanel(root, state, handlers({ onTab }));
      const lines = root.querySelectorAll(".jobs-line");
      expect(lines.length, `tab ${tab}`).toBe(1);
      expect(lines[0]?.textContent).toContain(SCAN_RESULTS_TEXT.scan);
      expect(lines[0]?.textContent).toContain(JOBS_LINE_TEXT.running);
      root.querySelector<HTMLButtonElement>(".jobs-open")?.click();
      expect(onTab).toHaveBeenCalledWith("scan");
    }
  });

  it("a running quiz-source add shows one jobs line on every other tab, and Open goes to the Tracks tab", () => {
    for (const tab of TABS.filter((other) => other !== "tracks")) {
      const onTab = vi.fn();
      renderPanel(
        root,
        {
          session,
          status: { kind: "idle" },
          sourceAddStatus: "reading",
          tab,
        },
        handlers({ onTab }),
      );
      const lines = root.querySelectorAll(".jobs-line");
      expect(lines.length, `tab ${tab}`).toBe(1);
      expect(lines[0]?.textContent).toContain(JOBS_LINE_TEXT.quizSource);
      expect(lines[0]?.textContent).toContain(JOBS_LINE_TEXT.running);
      root.querySelector<HTMLButtonElement>(".jobs-open")?.click();
      expect(onTab).toHaveBeenCalledWith("tracks");
    }
  });

  it("a scan the backend refuses ends as Failed in the jobs line, not as the earlier Done", async () => {
    const state: PanelState = {
      session,
      tab: "review",
      status: { kind: "idle" },
      lastJob: { kind: "scan", outcome: "done" },
    };
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: async () => ({
            ok: false as const,
            error: "refused",
            code: "timeout",
          }),
        },
      },
      state,
      draw: () => {},
    });
    await scan.onScan();
    renderPanel(root, state, handlers());
    const line = root.querySelector(".jobs-line");
    expect(line?.textContent).toContain(JOBS_LINE_TEXT.failed);
    expect(line?.textContent).not.toContain(JOBS_LINE_TEXT.done);
  });

  it("a new scan clears the earlier Done while it runs, then ends with its own outcome", async () => {
    const state: PanelState = {
      session,
      tab: "review",
      status: { kind: "idle" },
      lastJob: { kind: "scan", outcome: "done" },
    };
    let finish: (reply: PanelReply) => void = () => {};
    const scan = scanHandlers({
      api: {
        runtime: {
          sendMessage: () =>
            new Promise<PanelReply>((resolve) => {
              finish = resolve;
            }),
        },
      },
      state,
      draw: () => {},
    });
    const started = scan.onScan();
    expect(state.lastJob).toBeNull();
    renderPanel(root, state, handlers());
    const running = root.querySelector(".jobs-line")?.textContent ?? "";
    expect(running).toContain(JOBS_LINE_TEXT.running);
    expect(running).not.toContain(JOBS_LINE_TEXT.done);
    finish({ ok: false, error: "refused", code: "timeout" });
    await started;
    renderPanel(root, state, handlers());
    expect(root.querySelector(".jobs-state")?.textContent).toBe(
      JOBS_LINE_TEXT.failed,
    );
  });

  it("a quiz-source add with no goal ends as Failed in the jobs line after its screen closes", () => {
    const state: PanelState = {
      session,
      status: { kind: "idle" },
      // Library tab, not Goals: the jobs line shows only off the job's tab, and this source-add screen sits on Goals.
      tab: "review",
      trackScreen: { kind: "source-add", trackId: 7 },
    };
    const track = trackHandlers({
      state,
      send: async () => undefined as never,
      draw: () => {},
      onPlanPath: () => Promise.resolve(),
    });
    track.sourceAdd?.onAddSource("some text");
    state.trackScreen = null;
    state.sourceAddStatus = undefined;
    renderPanel(root, state, handlers());
    expect(root.querySelector(".jobs-name")?.textContent).toBe(
      JOBS_LINE_TEXT.quizSource,
    );
    expect(root.querySelector(".jobs-state")?.textContent).toBe(
      JOBS_LINE_TEXT.failed,
    );
  });

  it("a quiz-source add the user left during its send ends as Failed in the jobs line", async () => {
    const state: PanelState = {
      session,
      status: { kind: "idle" },
      // Library tab, not Goals: the jobs line shows only off the job's tab, and this source-add screen sits on Goals.
      tab: "review",
      trackScreen: { kind: "source-add", trackId: 7 },
      trackGoalIds: { 7: 3 },
    };
    let refuse: (err: Error) => void = () => {};
    const track = trackHandlers({
      state,
      send: <T>() =>
        new Promise<T>((_resolve, reject) => {
          refuse = reject;
        }),
      draw: () => {},
      onPlanPath: () => Promise.resolve(),
      readSource: readOneConcept,
    });
    await submitAndConfirm(track, state);
    // Closing the screen clears its status; the send still runs.
    state.trackScreen = null;
    state.sourceAddStatus = undefined;
    refuse(new Error("refused"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    renderPanel(root, state, handlers());
    expect(root.querySelector(".jobs-name")?.textContent).toBe(
      JOBS_LINE_TEXT.quizSource,
    );
    expect(root.querySelector(".jobs-state")?.textContent).toBe(
      JOBS_LINE_TEXT.failed,
    );
  });

  it("a quiz-source add the user left during its send ends as Done in the jobs line", async () => {
    const state: PanelState = {
      session,
      status: { kind: "idle" },
      // Library tab, not Goals: the jobs line shows only off the job's tab, and this source-add screen sits on Goals.
      tab: "review",
      trackScreen: { kind: "source-add", trackId: 7 },
      trackGoalIds: { 7: 3 },
    };
    let finishAdd: () => void = () => {};
    let sends = 0;
    const track = trackHandlers({
      state,
      send: <T>() => {
        sends += 1;
        // The add waits until the test resolves it; the reload after it resolves at once.
        if (sends > 1) return Promise.resolve({ ok: true, data: [] } as T);
        return new Promise<T>((resolve) => {
          finishAdd = () => resolve({ ok: true, data: [] } as T);
        });
      },
      draw: () => {},
      onPlanPath: () => Promise.resolve(),
      readSource: readOneConcept,
    });
    await submitAndConfirm(track, state);
    // Closing the screen clears its status; the send still runs.
    state.trackScreen = null;
    state.sourceAddStatus = undefined;
    finishAdd();
    await new Promise((resolve) => setTimeout(resolve, 0));
    renderPanel(root, state, handlers());
    expect(root.querySelector(".jobs-name")?.textContent).toBe(
      JOBS_LINE_TEXT.quizSource,
    );
    expect(root.querySelector(".jobs-state")?.textContent).toBe(
      JOBS_LINE_TEXT.done,
    );
  });

  it("a quiz-source add that succeeds ends as Done in the jobs line after the reload", async () => {
    const state: PanelState = {
      session,
      status: { kind: "idle" },
      // Library tab, not Goals: the jobs line shows only off the job's tab, and this source-add screen sits on Goals.
      tab: "review",
      trackScreen: { kind: "source-add", trackId: 7 },
      trackGoalIds: { 7: 3 },
    };
    const track = trackHandlers({
      state,
      send: async () => ({ ok: true, data: [] }) as never,
      draw: () => {},
      onPlanPath: () => Promise.resolve(),
      readSource: readOneConcept,
    });
    await submitAndConfirm(track, state);
    // The add and its reload finish in microtasks; a macrotask turn lets both settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    renderPanel(root, state, handlers());
    expect(root.querySelector(".jobs-name")?.textContent).toBe(
      JOBS_LINE_TEXT.quizSource,
    );
    expect(root.querySelector(".jobs-state")?.textContent).toBe(
      JOBS_LINE_TEXT.done,
    );
  });

  it("while a scan runs no tab, scan button or other control is disabled", () => {
    renderPanel(
      root,
      {
        session,
        status: { kind: "scanning" },
        scan: { running: true, chunks: [] },
        tab: "scan",
      },
      handlers(),
    );
    expect(root.querySelector("button.scan-page")).not.toBeNull();
    expect(root.querySelectorAll("wa-tab").length).toBeGreaterThan(0);
    expect(disabledControls(root)).toEqual([]);
  });

  it("while a quiz-source add reads, the add-source screen keeps every control enabled", () => {
    renderPanel(
      root,
      {
        session,
        status: { kind: "idle" },
        tab: "tracks",
        trackScreen: { kind: "source-add", trackId: 7 },
        sourceAddStatus: "reading",
      },
      handlers({
        sourceAdd: {
          onPasteText: vi.fn(),
          onChooseFile: vi.fn(),
          onUsePage: vi.fn(),
          onDraftInput: vi.fn(),
          onAddSource: vi.fn(),
          onCancel: vi.fn(),
        },
      }),
    );
    expect(root.querySelector("section.source-add .status")).not.toBeNull();
    expect(root.querySelector("section.source-add .add-source")).not.toBeNull();
    expect(disabledControls(root)).toEqual([]);
  });

  it("a quiz-source add that ends ok shows Done in the Tracks line shape", () => {
    renderPanel(
      root,
      {
        session,
        status: { kind: "idle" },
        lastJob: { kind: "quiz-source", outcome: "done" },
      },
      handlers(),
    );
    expect(root.querySelector(".jobs-name")?.textContent).toBe(
      JOBS_LINE_TEXT.quizSource,
    );
    expect(root.querySelector(".jobs-state")?.textContent).toBe(
      JOBS_LINE_TEXT.done,
    );
    expect(root.querySelector(".jobs-open")).not.toBeNull();
  });

  it("a job that ends ok shows Done in the same line shape", () => {
    renderPanel(
      root,
      {
        session,
        status: { kind: "idle" },
        lastJob: { kind: "scan", outcome: "done" },
        tab: "review",
      },
      handlers(),
    );
    const line = root.querySelector(".jobs-line");
    expect(line?.textContent).toContain(SCAN_RESULTS_TEXT.scan);
    expect(root.querySelector(".jobs-state")?.textContent).toBe(
      JOBS_LINE_TEXT.done,
    );
    expect(root.querySelector(".jobs-open")).not.toBeNull();
  });

  it("a failed scan and a failed quiz-source add show Failed in the same line shape", () => {
    renderPanel(
      root,
      { session, status: { kind: "error", reason: "failed" }, tab: "review" },
      handlers(),
    );
    expect(root.querySelector(".jobs-state")?.textContent).toBe(
      JOBS_LINE_TEXT.failed,
    );
    expect(root.querySelector(".jobs-name")?.textContent).toBe(
      SCAN_RESULTS_TEXT.scan,
    );

    renderPanel(
      root,
      {
        session,
        status: { kind: "idle" },
        sourceAddStatus: "failed",
      },
      handlers(),
    );
    expect(root.querySelector(".jobs-state")?.textContent).toBe(
      JOBS_LINE_TEXT.failed,
    );
    expect(root.querySelector(".jobs-name")?.textContent).toBe(
      JOBS_LINE_TEXT.quizSource,
    );
  });

  it("a running scan shows no jobs line on the Scan tab, where its own screen shows it", () => {
    renderPanel(
      root,
      {
        session,
        status: { kind: "scanning" },
        scan: { running: true, chunks: [] },
        tab: "scan",
      },
      handlers(),
    );
    expect(root.querySelector(".jobs-line")).toBeNull();
  });

  it("a running quiz-source add shows no jobs line on the Tracks tab", () => {
    renderPanel(
      root,
      {
        session,
        status: { kind: "idle" },
        sourceAddStatus: "reading",
        tab: "tracks",
      },
      handlers(),
    );
    expect(root.querySelector(".jobs-line")).toBeNull();
  });

  it("no job running or recent: no jobs line", () => {
    renderPanel(
      root,
      { session, status: { kind: "idle" } },
      handlers(),
    );
    expect(root.querySelector(".jobs-line")).toBeNull();
  });
});
