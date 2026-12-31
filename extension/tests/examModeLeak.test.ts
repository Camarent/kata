import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wireBackground, type ChromeLike } from "../src/background";
import type { Backend } from "../src/backgroundBackend";
import { ExamModeFlag, type ExamSessionReply } from "../src/examMode";
import { watchExamQuestion } from "../src/content";
import { PAGE_TEXT_MIN_INTERVAL_MS } from "../src/examModePageText";
import type { ExamReadingMessage } from "../src/messages";
import type { StorageArea } from "../src/tokenStore";
import type { PanelHandlers } from "../src/types";
import type { PanelState } from "../src/sidepanelState";
import { examModeWiring } from "../src/sidepanelExamMode";
import { renderPanel } from "../src/sidepanel";
import { renderScanTab } from "../src/sidepanelViews";
import { REVIEW_QUIZ_EMPTY } from "../src/ui/strings";

const T0 = 1_700_000_000_000;
const SENTINEL_QUESTION = "SENTINEL-QUESTION-7f3a";
const SENTINEL_CHOICE = "SENTINEL-CHOICE-9c1e";
const SENTINEL_OTHER = "SENTINEL-OTHER-4b2d";
const SENTINEL_PICKED = SENTINEL_CHOICE;
const SESSION_KEYS = ["idleTimeoutSeconds", "lastActivityAt", "sessionId", "startedAt"];

const READABLE_PAGE = `
  <h2>${SENTINEL_QUESTION}</h2>
  <label><input type="radio" name="q1" checked> ${SENTINEL_CHOICE}</label>
  <label><input type="radio" name="q1"> ${SENTINEL_OTHER}</label>`;
const SENTINEL_PAGE = "SENTINEL-PAGE-2e8d";
const SENTINEL_PASSWORD = "SENTINEL-PASSWORD-5a6c";

/** One write seen by the recording storage fakes: which area, which key, which value. */
interface Write {
  area: string;
  key: string;
  value: unknown;
}

/** Storage fakes for local, session and sync: each one records every write it gets. */
function recordingAreas(writes: Write[]): Record<"local" | "session" | "sync", StorageArea> {
  const make = (area: string): StorageArea => {
    const items = new Map<string, unknown>();
    return {
      async get(key) {
        return items.has(key) ? { [key]: items.get(key) } : {};
      },
      async set(values) {
        for (const [key, value] of Object.entries(values)) {
          items.set(key, value);
          writes.push({ area, key, value });
        }
      },
      async remove(key) {
        items.delete(key);
        writes.push({ area, key, value: undefined });
      },
    };
  };
  return { local: make("local"), session: make("session"), sync: make("sync") };
}

/** Lets the pending promise chain run, then drains the fake retry timer. */
async function drain(): Promise<void> {
  await vi.runAllTimersAsync();
}

describe("exam mode leak: question text stays out of storage and the console", () => {
  let writes: Write[];
  let stop: (() => void) | undefined;
  let listener: (message: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean | void;
  let consoleSpies: ReturnType<typeof vi.spyOn>[];

  beforeEach(() => {
    vi.useFakeTimers();
    writes = [];
    document.body.innerHTML = READABLE_PAGE;
    consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("the sentinel reaches only the request body of the send; storage and console never see it", async () => {
    // The chrome-like storage the wiring sees: all three areas are the recording fakes, so a write to any of them lands in `writes`.
    const areas = recordingAreas(writes);
    const storage = { local: areas.local, session: areas.session, sync: areas.sync, onChanged: { addListener: () => undefined } };
    // The flag reads and writes local, as the top-level entry builds it (background.ts, chrome.storage.local).
    const flag = new ExamModeFlag(storage.local, storage.onChanged);
    const session: ExamSessionReply = {
      sessionId: "7",
      startedAt: T0,
      lastActivityAt: T0,
      idleTimeoutSeconds: 3 * 3600,
    };
    await flag.set(session);

    // The 'send' fake: the first call fails (network error, so the retry runs); the second answers 503 (dropped).
    const bodies: unknown[] = [];
    let call = 0;
    const examModeSignal = vi.fn(async (_sessionId: number, signal: unknown) => {
      bodies.push(signal);
      call += 1;
      if (call === 1) throw new Error("network down");
      return { status: 503 };
    });
    const backend = { examModeSignal } as unknown as Backend;
    const api = {
      action: { onClicked: { addListener: () => undefined } },
      tabs: { onUpdated: { addListener: () => undefined } },
      storage,
      runtime: {
        onMessage: {
          addListener: (fn: typeof listener) => {
            listener = fn;
          },
        },
      },
    } as unknown as ChromeLike;
    wireBackground(api, backend, { flag, now: () => T0 });

    // Content side: the real watch and reader, forwarding each reading to the background listener.
    const contentFlag = { isOn: () => flag.isOn(T0), sessionId: () => "7" };
    const sentToBackground: ExamReadingMessage[] = [];
    stop = watchExamQuestion(document, contentFlag, (m) => {
      sentToBackground.push(m);
      listener(m, {}, () => undefined);
    });
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    await drain();

    expect(sentToBackground).toHaveLength(1);
    expect(sentToBackground[0]?.picked).toBe(0);
    expect(examModeSignal).toHaveBeenCalledTimes(2);
    expect(bodies).toHaveLength(2);
    for (const body of bodies) {
      expect(JSON.stringify(body)).toContain(SENTINEL_QUESTION);
      expect(JSON.stringify(body)).toContain(SENTINEL_PICKED);
    }

    // Storage: no write, in any area, carries the sentinel in its key or its value.
    for (const write of writes) {
      expect(JSON.stringify(write)).not.toContain("SENTINEL");
    }
    // The flag holds exactly the four clock and id fields after the run.
    const stored = writes.filter((w) => w.area === "local" && w.key === "kata.examMode");
    expect(stored.length).toBeGreaterThan(0);
    const last = stored[stored.length - 1]?.value as Record<string, unknown>;
    expect(Object.keys(last).sort()).toEqual(SESSION_KEYS);

    // Console: no argument of any level carries the sentinel.
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(JSON.stringify(call)).not.toContain("SENTINEL");
      }
    }
  });

  it("page text reaches only the request body of the page send; storage and console never see it", async () => {
    document.body.innerHTML = `<p>${SENTINEL_PAGE}</p><input type="password" value="${SENTINEL_PASSWORD}">`;
    const areas = recordingAreas(writes);
    const storage = { local: areas.local, session: areas.session, sync: areas.sync, onChanged: { addListener: () => undefined } };
    const flag = new ExamModeFlag(storage.local, storage.onChanged);
    await flag.set({ sessionId: "7", startedAt: T0, lastActivityAt: T0, idleTimeoutSeconds: 3 * 3600 });

    const pageBodies: string[] = [];
    const examModePage = vi.fn(async (_sessionId: number, text: string) => {
      pageBodies.push(text);
      return { status: 202 };
    });
    const backend = { examModePage } as unknown as Backend;
    const api = {
      action: { onClicked: { addListener: () => undefined } },
      tabs: { onUpdated: { addListener: () => undefined } },
      storage,
      runtime: {
        onMessage: {
          addListener: (fn: typeof listener) => {
            listener = fn;
          },
        },
      },
    } as unknown as ChromeLike;
    wireBackground(api, backend, { flag, now: () => T0 });

    const contentFlag = { isOn: () => flag.isOn(T0), sessionId: () => "7" };
    stop = watchExamQuestion(
      document,
      contentFlag,
      () => undefined,
      undefined,
      (text) => listener({ type: "examMode:pageText", text }, { tab: { url: "https://exam.test/page" } }, () => undefined),
    );
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    await drain();

    expect(examModePage).toHaveBeenCalledTimes(1);
    expect(pageBodies[0]).toContain(SENTINEL_PAGE);
    expect(pageBodies[0]).not.toContain(SENTINEL_PASSWORD);
    for (const write of writes) {
      expect(JSON.stringify(write)).not.toContain("SENTINEL");
    }
    for (const spy of consoleSpies) {
      for (const call of spy.mock.calls) {
        expect(JSON.stringify(call)).not.toContain("SENTINEL");
      }
    }
  });

  it.each([503, 413])("a page send answered %i is not retried", async (status) => {
    document.body.innerHTML = `<p>${SENTINEL_PAGE}</p>`;
    const areas = recordingAreas(writes);
    const storage = { local: areas.local, session: areas.session, sync: areas.sync, onChanged: { addListener: () => undefined } };
    const flag = new ExamModeFlag(storage.local, storage.onChanged);
    await flag.set({ sessionId: "7", startedAt: T0, lastActivityAt: T0, idleTimeoutSeconds: 3 * 3600 });

    const examModePage = vi.fn(async (_sessionId: number, _text: string) => ({ status }));
    const backend = { examModePage } as unknown as Backend;
    const api = {
      action: { onClicked: { addListener: () => undefined } },
      tabs: { onUpdated: { addListener: () => undefined } },
      storage,
      runtime: {
        onMessage: {
          addListener: (fn: typeof listener) => {
            listener = fn;
          },
        },
      },
    } as unknown as ChromeLike;
    wireBackground(api, backend, { flag, now: () => T0 });

    const contentFlag = { isOn: () => flag.isOn(T0), sessionId: () => "7" };
    stop = watchExamQuestion(
      document,
      contentFlag,
      () => undefined,
      undefined,
      (text) => listener({ type: "examMode:pageText", text }, { tab: { url: "https://exam.test/refused" } }, () => undefined),
    );
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    await drain();

    expect(examModePage).toHaveBeenCalledTimes(1);
  });

  it("the content side builds and sends page text at most once per interval for one page", async () => {
    document.body.innerHTML = `<p>${SENTINEL_PAGE}</p>`;
    const sendPage = vi.fn((_text: string) => undefined);
    const contentFlag = { isOn: () => true, sessionId: () => "7" };
    stop = watchExamQuestion(document, contentFlag, () => undefined, undefined, sendPage);

    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    expect(sendPage).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(PAGE_TEXT_MIN_INTERVAL_MS);
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    expect(sendPage).toHaveBeenCalledTimes(2);
  });
});

/** A panel state with an open Quiz me run on Review, a Today daily session and a track quiz screen. */
function studyOpenState(): PanelState {
  return {
    session: null,
    status: { kind: "idle" },
    tab: "scan",
    reviewQuiz: { status: "loading" },
    todaySession: true,
    trackScreen: { kind: "quiz", trackId: 3 },
  };
}

/** Exam-mode handlers over the state; the state read answers per `reply`. */
function wiringOver(state: PanelState, reply: unknown) {
  return examModeWiring({
    state,
    send: vi.fn(async () => undefined) as never,
    sendMessage: vi.fn(async () => reply) as never,
    listConceptAliases: vi.fn(async () => []),
    draw: vi.fn(),
  });
}

describe("exam mode clears open study views on the panel", () => {
  it("loadExamMode with exam mode on clears the quiz run, the daily session and the track quiz screen", async () => {
    const state = studyOpenState();
    await wiringOver(state, { ok: true, data: { sessionId: "7" } }).loadExamMode();
    expect(state.examMode).toBe(true);
    expect(state.reviewQuiz).toBeNull();
    expect(state.todaySession).toBe(false);
    expect(state.trackScreen).toEqual({ kind: "detail", trackId: 3 });
  });

  it("loadExamMode with a failed read clears the same views and hides the Quiz me button", async () => {
    const state = studyOpenState();
    await wiringOver(state, { ok: false, error: "relay_offline" }).loadExamMode();
    expect(state.examReadFailed).toBe(true);
    expect(state.examMode).not.toBe(true);
    expect(state.reviewQuiz).toBeNull();
    expect(state.todaySession).toBe(false);
    expect(state.trackScreen).toEqual({ kind: "detail", trackId: 3 });
    const onScanQuiz = vi.fn();
    const tab = renderScanTab({ ...state, examReadFailed: true }, { onScanQuiz } as unknown as PanelHandlers);
    expect(tab.querySelector(".scan-quiz")).toBeNull();
  });

  it("renderScanTab draws no open quiz run while exam mode or a failed read is set", () => {
    const quizRun = {} as unknown as PanelHandlers["quizRun"];
    const withRun = { ...studyOpenState(), examReadFailed: true, reviewQuiz: { status: "empty" as const } };
    const withoutRun = { ...studyOpenState(), examReadFailed: true, reviewQuiz: null };
    const handlers = { quizRun } as unknown as PanelHandlers;
    expect(renderScanTab(withRun, handlers).textContent).toBe(renderScanTab(withoutRun, handlers).textContent);
  });

  it("the Library concept tree draws no open quiz run while exam mode is on", () => {
    const quizRun = {} as unknown as PanelHandlers["quizRun"];
    const handlers = { quizRun } as unknown as PanelHandlers;
    // A fresh root per draw: the panel keeps its screen by key, so a second draw into one root would not redraw.
    const draw = (state: PanelState): string => {
      const root = document.createElement("main");
      document.body.append(root);
      renderPanel(root, { ...state, tab: "review" }, handlers);
      const text = root.textContent ?? "";
      root.remove();
      return text;
    };
    // A review row gives the tree a distinct text, so a quiz run drawn in its place changes the output.
    const review = [{ conceptId: 1, label: "SENTINEL-CONCEPT-3d9b", state: null, evidence: "" }];
    const session = { baseUrl: "https://example.test" } as never;
    const withRun = draw({ session, status: { kind: "idle" }, examMode: true, review, reviewQuiz: { status: "empty" } });
    const withoutRun = draw({ session, status: { kind: "idle" }, examMode: true, review, reviewQuiz: null });
    expect(withoutRun).toContain("SENTINEL-CONCEPT-3d9b");
    expect(withRun).not.toContain(REVIEW_QUIZ_EMPTY);
    expect(withRun).toBe(withoutRun);
  });
});
