import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAM_MODE_KEY } from "../src/examMode";
import { rulesFromStorage, watchExamQuestion } from "../src/content";
import type { ExamReadingMessage } from "../src/messages";
import { DEFAULT_RULES, readExamQuestions } from "../src/examModeReader";
import type { ExamRule } from "../src/examModeRules";

/** A stored rule that matches no element of the test pages: it proves the stored list is the one used. */
const STORED_RULE: ExamRule = { id: "stored", container: ".stored-group", option: ".stored-option", question: "h2", picked: "checked" };

const TWO_QUESTIONS = `
  <h2>What does TS stand for?</h2>
  <label><input type="radio" name="q1" checked> TypeScript</label>
  <label><input type="radio" name="q1"> Typed Script</label>
  <h2>What does JS stand for?</h2>
  <label><input type="radio" name="q2"> JavaScript</label>
  <label><input type="radio" name="q2" checked> Java Source</label>`;

describe("content exam rules and per-position readings", () => {
  let stop: (() => void) | undefined;
  let sent: ExamReadingMessage[];

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    document.body.innerHTML = TWO_QUESTIONS;
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  function changePage(html: string): void {
    document.body.innerHTML = html;
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
  }

  it("sends every question on the page, each at its own position", () => {
    stop = watchExamQuestion(document, { isOn: () => true, sessionId: () => "7" }, (m) => sent.push(m), (page) =>
      readExamQuestions(page, DEFAULT_RULES),
    );
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    expect(sent.map((m) => [m.position, m.question])).toEqual([
      [1, "What does TS stand for?"],
      [2, "What does JS stand for?"],
    ]);
  });

  it("sends the page text when no rule reads a question, and nothing when one does", () => {
    const pages: string[] = [];
    stop = watchExamQuestion(
      document,
      { isOn: () => true, sessionId: () => "7" },
      (m) => sent.push(m),
      (page) => readExamQuestions(page, DEFAULT_RULES),
      (text) => pages.push(text),
    );
    document.body.innerHTML = "<p>Plain article text with no question.</p>";
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    expect(pages).toEqual(["Plain article text with no question."]);
    expect(sent).toEqual([]);
    document.body.innerHTML = TWO_QUESTIONS;
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    expect(pages).toHaveLength(1);
  });

  it("sends no page text while exam mode is off", () => {
    const pages: string[] = [];
    stop = watchExamQuestion(
      document,
      { isOn: () => false, sessionId: () => null },
      (m) => sent.push(m),
      (page) => readExamQuestions(page, DEFAULT_RULES),
      (text) => pages.push(text),
    );
    document.body.innerHTML = "<p>Plain article text.</p>";
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    expect(pages).toEqual([]);
  });

  it("re-sends only the position whose reading changed", () => {
    stop = watchExamQuestion(document, { isOn: () => true, sessionId: () => "7" }, (m) => sent.push(m), (page) =>
      readExamQuestions(page, DEFAULT_RULES),
    );
    changePage(TWO_QUESTIONS);
    changePage(TWO_QUESTIONS.replace("Java Source", "Java Bean"));
    expect(sent.map((m) => m.position)).toEqual([1, 2, 2]);
    expect(sent[2]?.choices).toEqual(["JavaScript", "Java Bean"]);
  });

  it("stored rules replace the bundled default list; an empty or malformed store falls back to it", () => {
    expect(rulesFromStorage([STORED_RULE])).toEqual([STORED_RULE]);
    expect(rulesFromStorage(undefined)).toEqual(DEFAULT_RULES);
    expect(rulesFromStorage([])).toEqual(DEFAULT_RULES);
    expect(rulesFromStorage("not a list")).toEqual(DEFAULT_RULES);
  });
});


type Listener = (changes: Record<string, { newValue?: unknown }>) => void;

/** Fake chrome: storage.local holds `data`, onChanged listeners are captured, sendMessage is a spy. */
function fakeChrome(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial };
  const listeners: Listener[] = [];
  const sendMessage = vi.fn(async (_message: unknown) => undefined);
  const chromeLike = {
    runtime: { sendMessage },
    storage: {
      local: {
        async get(key: string) {
          return key in data ? { [key]: data[key] } : {};
        },
        async set(items: Record<string, unknown>) {
          Object.assign(data, items);
        },
        async remove(key: string) {
          delete data[key];
        },
      },
      onChanged: {
        addListener(listener: Listener) {
          listeners.push(listener);
        },
      },
    },
  };
  /** Plays the role of another tab writing `key` to storage. */
  const fire = (key: string, newValue: unknown): void => {
    data[key] = newValue;
    for (const listener of listeners) listener({ [key]: { newValue } });
  };
  return { chromeLike, data, sendMessage, fire };
}

const session = () => ({
  sessionId: "s1",
  startedAt: Date.now(),
  lastActivityAt: Date.now(),
  idleTimeoutSeconds: 600,
});

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The module keeps one shared view, so each test loads a fresh copy after its chrome stub. */
async function loadModule() {
  vi.resetModules();
  return import("../src/examModeContent");
}

describe("contentExamMode", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is off and silent without an extension runtime", async () => {
    const { contentExamMode } = await loadModule();
    const view = contentExamMode();
    expect(view.isOn()).toBe(false);
    const unsubscribe = view.subscribe(() => {
      throw new Error("never called");
    });
    expect(() => unsubscribe()).not.toThrow();
  });

  it("reads the stored flag on load", async () => {
    const fake = fakeChrome({ [EXAM_MODE_KEY]: session() });
    vi.stubGlobal("chrome", fake.chromeLike);
    const { contentExamMode } = await loadModule();
    const view = contentExamMode();
    await flush();
    expect(view.isOn()).toBe(true);
  });

  it("notifies subscribers only when the exam key changes", async () => {
    const fake = fakeChrome();
    vi.stubGlobal("chrome", fake.chromeLike);
    const { contentExamMode } = await loadModule();
    const view = contentExamMode();
    await flush();
    let calls = 0;
    view.subscribe(() => {
      calls += 1;
    });
    fake.fire("kata.somethingElse", 1);
    expect(calls).toBe(0);
    fake.fire(EXAM_MODE_KEY, session());
    expect(calls).toBe(1);
    expect(view.isOn()).toBe(true);
  });

  it("stops notifying a subscriber after its unsubscribe runs", async () => {
    const fake = fakeChrome();
    vi.stubGlobal("chrome", fake.chromeLike);
    const { contentExamMode } = await loadModule();
    const view = contentExamMode();
    await flush();
    let calls = 0;
    const unsubscribe = view.subscribe(() => {
      calls += 1;
    });
    unsubscribe();
    fake.fire(EXAM_MODE_KEY, session());
    expect(calls).toBe(0);
  });

  it("sends start for on and end for off, once each, with no other message", async () => {
    const fake = fakeChrome();
    vi.stubGlobal("chrome", fake.chromeLike);
    const { toggleExamMode } = await loadModule();
    toggleExamMode(true);
    toggleExamMode(false);
    expect(fake.sendMessage.mock.calls).toEqual([
      [{ type: "panel:examMode:start" }],
      [{ type: "panel:examMode:end" }],
    ]);
  });
});
