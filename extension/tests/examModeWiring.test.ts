// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { wireBackground, type ChromeLike } from "../src/background";
import type { Backend } from "../src/backgroundBackend";
import { ExamModeFlag, type ExamSessionReply } from "../src/examMode";
import { watchExamQuestion, type ExamWatchFlag } from "../src/content";
import type { ExamReadingMessage } from "../src/messages";
import type { StorageArea } from "../src/tokenStore";
import { DEFAULT_RULES, readExamQuestions } from "../src/examModeReader";
import { queryDeep } from "./helpers/shadow";

/** The reader the content script builds with the bundled rules. */
const readAll = (page: Document) => readExamQuestions(page, DEFAULT_RULES);
const HOUR_MS = 3600 * 1000;
const T0 = 1_700_000_000_000;
const UNREADABLE_ID = "kata-exam-unreadable";

const READABLE_PAGE = `
  <h2>What does TS stand for?</h2>
  <label><input type="radio" name="q1" checked> TypeScript</label>
  <label><input type="radio" name="q1"> Typed Script</label>`;

/** Storage fake: a plain map behind the StorageArea methods. */
function memoryArea(): StorageArea {
  const items = new Map<string, unknown>();
  return {
    async get(key) {
      return items.has(key) ? { [key]: items.get(key) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

/** A flag already on, for the given session, started at T0 with a three-hour idle timeout. */
async function flagOn(): Promise<ExamModeFlag> {
  const flag = new ExamModeFlag(memoryArea(), { addListener: () => undefined });
  const session: ExamSessionReply = {
    sessionId: "7",
    startedAt: T0,
    lastActivityAt: T0,
    idleTimeoutSeconds: 3 * 3600,
  };
  await flag.set(session);
  return flag;
}

/** Lets the pending promise chain of the background run to its end. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("content question watch", () => {
  const stops: (() => void)[] = [];
  let sent: ExamReadingMessage[];
  let on: boolean;
  const flag: ExamWatchFlag = { isOn: () => on, sessionId: () => "7" };

  /** Starts the watch with `send`, then fires one change so a reading is due. */
  function start(read = readAll, send = (m: ExamReadingMessage) => void sent.push(m)): void {
    stops.push(watchExamQuestion(document, flag, send, read));
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    on = true;
    document.body.innerHTML = READABLE_PAGE;
  });

  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("flag on and a readable page: exactly one reading message", () => {
    start();
    expect(sent).toEqual([
      { type: "examMode:reading", position: 1, question: "What does TS stand for?", choices: ["TypeScript", "Typed Script"], picked: 0 },
    ]);
  });

  it("an identical repeated reading is not re-sent", () => {
    start();
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(1);
  });

  it("unreadable page: notice shown, zero messages", () => {
    document.body.innerHTML = "<p>no question here</p>";
    start();
    expect(sent).toEqual([]);
    expect(queryDeep(document, `#${UNREADABLE_ID}`)).not.toBeNull();
  });

  it("flag off: zero reads and zero messages", () => {
    on = false;
    const read = vi.fn(readAll);
    start(read);
    expect(read).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("the handler returns before a never-resolving send resolves", () => {
    // The send hands a never-settling promise to the runtime and returns at once, as the content script does.
    const pending = new Promise<unknown>(() => undefined);
    const send = (m: ExamReadingMessage) => {
      sent.push(m);
      return pending;
    };
    start(readAll, send);
    expect(sent).toHaveLength(1);
    // A changed reading at the same position while the first send is still pending is sent at once too: nothing waits on the send.
    document.body.innerHTML = READABLE_PAGE.replace("TS stand", "JS stand");
    document.body.dispatchEvent(new Event("change", { bubbles: true }));
    vi.advanceTimersByTime(1000);
    expect(sent.map((m) => m.position)).toEqual([1, 1]);
  });
});

describe("background exam readings", () => {
  let clock: number;
  let api: ChromeLike;
  let listener: (message: unknown, sender: unknown, sendResponse: (r: unknown) => void) => boolean | void;
  const reading = { type: "examMode:reading", position: 1, question: "q", choices: ["a", "b"], picked: null };

  /** Wires the background with a signal fake that answers `status`. */
  function wire(flag: ExamModeFlag, status: number) {
    const examModeSignal = vi.fn(async () => ({ status }));
    const backend = { examModeSignal } as unknown as Backend;
    api = {
      action: { onClicked: { addListener: () => undefined } },
      tabs: { onUpdated: { addListener: () => undefined } },
      runtime: {
        onMessage: {
          addListener: (fn: typeof listener) => {
            listener = fn;
          },
        },
      },
    } as unknown as ChromeLike;
    wireBackground(api, backend, { flag, now: () => clock });
    return { examModeSignal };
  }

  beforeEach(() => {
    clock = T0;
  });

  it("a reading sent at t0+2h59 keeps the flag on past t0+3h30 and off past t0+2h59+3h", async () => {
    const flag = await flagOn();
    wire(flag, 202);
    clock = T0 + 2 * HOUR_MS + 59 * 60 * 1000;
    listener(reading, {}, () => undefined);
    await vi.waitFor(() => expect(flag.current()?.lastActivityAt).toBe(clock));
    expect(flag.isOn(T0 + 3 * HOUR_MS + 30 * 60 * 1000)).toBe(true);
    expect(flag.isOn(clock + 3 * HOUR_MS)).toBe(false);
  });

  it("a dropped outcome does not touch the idle clock", async () => {
    const flag = await flagOn();
    const { examModeSignal } = wire(flag, 422);
    clock = T0 + HOUR_MS;
    listener(reading, {}, () => undefined);
    await vi.waitFor(() => expect(examModeSignal).toHaveBeenCalled());
    await settle();
    expect(flag.current()?.lastActivityAt).toBe(T0);
  });

  it("an ended outcome (409) clears the flag", async () => {
    const flag = await flagOn();
    const { examModeSignal } = wire(flag, 409);
    listener(reading, {}, () => undefined);
    await vi.waitFor(() => expect(examModeSignal).toHaveBeenCalled());
    await vi.waitFor(() => expect(flag.current()).toBeNull());
  });

  it("a reading with exam mode off is not posted", async () => {
    const flag = new ExamModeFlag(memoryArea(), { addListener: () => undefined });
    const { examModeSignal } = wire(flag, 202);
    listener(reading, {}, () => undefined);
    await settle();
    expect(examModeSignal).not.toHaveBeenCalled();
  });
});
