import { describe, expect, it, vi } from "vitest";
import { createBackend } from "../src/backgroundBackend";
import { createConceptScanner } from "../src/backgroundRescan";
import { ExamModeFlag, type StorageChangeSource } from "../src/examMode";
import { contentGate, failClosedFlag, gateBackend } from "../src/examModeGate";
import type { ChromeLike } from "../src/messages";
import { TokenStore, type StorageArea } from "../src/tokenStore";

const BASE_URL = "https://core.test";
const FLAG_KEY = "kata.examMode";
const SESSION_KEY = "kata.session";

/** In-memory stand-in for chrome.storage.local. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea {
  const items = new Map<string, unknown>(Object.entries(initial));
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

function noChanges(): StorageChangeSource {
  return { addListener() {} };
}

/** A stored flag for a live session: idle timeout not yet passed. */
function flagOnValue() {
  return { sessionId: "7", startedAt: Date.now(), lastActivityAt: Date.now(), idleTimeoutSeconds: 60 };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

/** Counting fake core: every request is counted and answered with an empty body. */
function countingFetch() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET") === "GET" && url.endsWith("/jokes/sources")) return json([]);
    if (url.endsWith("/jokes/next")) return json({ id: 1, text: "joke" });
    return json({ detail: "not in fake" }, 404);
  });
}

/** A backend behind the gate, with the flag turned on or off and the fake core counted. */
async function gatedBackend(flagOn: boolean, extra: Record<string, unknown> = {}, api?: ChromeLike) {
  const fetchImpl = countingFetch();
  const flagValue = flagOn ? { [FLAG_KEY]: flagOnValue() } : {};
  const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" }, ...flagValue, ...extra });
  const flag = new ExamModeFlag(area, noChanges());
  await flag.load();
  const backend = createBackend(api ?? ({} as unknown as ChromeLike), area, fetchImpl as unknown as typeof fetch);
  return { backend: gateBackend(backend, flag), raw: backend, fetchImpl, flag, area };
}

describe("gateBackend with exam mode on", () => {
  it("auto-scans no listed site while exam mode is on", async () => {
    // A fake tab API: with the gate removed the scan reaches sendMessage, so the spy names the gate.
    const sendMessage = vi.fn(async () => ({ blocks: [{ id: "b1", text: "a readable block of page text" }] }));
    const api = { tabs: { query: vi.fn(async () => [{ id: 1 }]), sendMessage } } as unknown as ChromeLike;
    const { backend, fetchImpl } = await gatedBackend(true, { "kata.autoScanSites": ["https://page.test"] }, api);
    await expect(backend.autoScanPage(1, "https://page.test/lesson")).resolves.toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(0);
  });

  it("answers each gated method with its empty value and sends nothing to the core", async () => {
    const { backend, fetchImpl } = await gatedBackend(true);
    // Each call is followed by a zero-count check, so a dropped gate fails on its own line.
    const quiet = <T>(value: T): T => {
      expect(fetchImpl).toHaveBeenCalledTimes(0);
      return value;
    };
    expect(quiet(await backend.scan())).toEqual([]);
    expect(quiet(await backend.scanConcepts())).toEqual({ error: "exam mode is on", code: "exam_mode" });
    expect(quiet(await backend.topicOverview(3))).toEqual({
      topicId: 3,
      area: "",
      topic: "",
      counts: { new: 0, learning: 0, known: 0 },
      concepts: [],
    });
    expect(quiet(backend.pageMutated(1))).toBeUndefined();
    expect(quiet(backend.tabNavigated(1))).toBeUndefined();
    expect(quiet(backend.tabNavigated(1, "https://ex.test/lesson"))).toBeUndefined();
    expect(quiet(await backend.miniQuiz())).toEqual([]);
    await expect(backend.addQuizSource("https://quiz.test/a")).rejects.toMatchObject({ status: 403, code: "exam_mode" });
    expect(quiet(await backend.requestSummary("https://page.test", "text"))).toEqual({ status: "done", summary: "" });
    expect(quiet(await backend.cachedSummary("https://page.test", "sha"))).toBeNull();
    expect(quiet(await backend.nextJoke())).toBeNull();
    expect(quiet(await backend.listJokeSources())).toEqual([]);
    expect(quiet(await backend.modelhost({ action: "start" } as never))).toBe("pending");
    await expect(backend.createCourse("Algebra")).resolves.toBeUndefined();
    quiet(0);
    await expect(backend.regenerateCourse(4)).resolves.toBeUndefined();
    quiet(0);
    expect(quiet(await backend.courseConcepts(4))).toEqual([]);
    quiet(0);
  });

  it("drops the navigated url instead of forwarding it to the backend", async () => {
    const { backend, raw } = await gatedBackend(true);
    const spy = vi.spyOn(raw, "tabNavigated");
    backend.tabNavigated(3, "https://ex.test/lesson#a");
    expect(spy).not.toHaveBeenCalled();
  });

  it("keeps the mark and session methods reachable when exam mode is on", async () => {
    const { backend, fetchImpl } = await gatedBackend(true);
    expect(typeof backend.examModeState).toBe("function");
    expect(typeof backend.signIn).toBe("function");
    expect(typeof backend.disconnect).toBe("function");
    expect(backend.progress).toBeDefined();
    expect(fetchImpl).toHaveBeenCalledTimes(0);
  });
});

/** Each path method with its arguments; the outline and check input are not read by the gate. */
const PATH_CALLS: Array<[string, (backend: ReturnType<typeof gateBackend>) => Promise<unknown>]> = [
  ["planPath", (b) => b.planPath(3, 4)],
  ["getPath", (b) => b.getPath(3)],
  ["saveOutline", (b) => b.saveOutline(3, {} as never)],
  ["startPath", (b) => b.startPath(3)],
  ["openLesson", (b) => b.openLesson(3, 5)],
  ["answerCheck", (b) => b.answerCheck(3, 5, {} as never)],
];

describe("gateBackend path methods with exam mode on", () => {
  it.each(PATH_CALLS)("refuses %s with the exam mode code and sends nothing to the core", async (_name, call) => {
    const { backend, fetchImpl } = await gatedBackend(true);
    await expect(call(backend)).rejects.toMatchObject({ status: 403, code: "exam_mode" });
    expect(fetchImpl).toHaveBeenCalledTimes(0);
  });
});

describe("gateBackend path methods with exam mode off", () => {
  it.each(PATH_CALLS)("passes %s through to the core", async (_name, call) => {
    const { backend, fetchImpl } = await gatedBackend(false);
    await call(backend).catch(() => undefined);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("gateBackend with exam mode off", () => {
  it("passes a gated method through to the core", async () => {
    const { backend, fetchImpl } = await gatedBackend(false);
    expect(await backend.listJokeSources()).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("forwards the navigated url to the backend's tabNavigated", async () => {
    const { backend, raw } = await gatedBackend(false);
    const spy = vi.spyOn(raw, "tabNavigated");
    backend.tabNavigated(3, "https://ex.test/lesson#a");
    expect(spy).toHaveBeenCalledWith(3, "https://ex.test/lesson#a");
  });
});

describe("rescan armed before an exam", () => {
  it("does not scan when its debounce fires while the exam is on", async () => {
    vi.useFakeTimers();
    try {
      const sendMessage = vi.fn(async () => ({ blocks: [] }));
      const api = { tabs: { sendMessage } } as unknown as ChromeLike;
      const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
      let blocked = false;
      const scanner = createConceptScanner({
        api,
        tokens: new TokenStore(area),
        clientFor: () => ({}) as never,
        pollMs: 1,
        maxWaitMs: 1,
        blocked: () => blocked,
      });
      scanner.startRescan(5, "page", { concepts: [] } as never);
      scanner.pageMutated(5);
      blocked = true;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sendMessage).not.toHaveBeenCalledWith(5, { type: "scan" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("failClosedFlag", () => {
  it("reports on until the load ends, then follows the flag", async () => {
    const inner = new ExamModeFlag(memoryArea(), noChanges());
    const flag = failClosedFlag(inner);
    expect(flag.isOn()).toBe(true);
    await flag.load();
    expect(flag.isOn()).toBe(false);
  });

  it("stays on when the load fails", async () => {
    const flag = failClosedFlag({ isOn: () => false, load: () => Promise.reject(new Error("storage")) });
    await expect(flag.load()).rejects.toThrow("storage");
    expect(flag.isOn()).toBe(true);
  });
});

describe("contentGate", () => {
  it("allows every content feature only while exam mode is off", async () => {
    const off = new ExamModeFlag(memoryArea(), noChanges());
    await off.load();
    const offGate = contentGate(off);
    expect([offGate.highlightAllowed(), offGate.overlayAllowed(), offGate.jokeAllowed(), offGate.quizPinAllowed()]).toEqual([true, true, true, true]);

    const on = new ExamModeFlag(memoryArea({ [FLAG_KEY]: flagOnValue() }), noChanges());
    await on.load();
    const onGate = contentGate(on);
    expect([onGate.highlightAllowed(), onGate.overlayAllowed(), onGate.jokeAllowed(), onGate.quizPinAllowed()]).toEqual([false, false, false, false]);
  });
});
