import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAM_MODE_KEY } from "../src/examMode";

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
