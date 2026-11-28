import { afterEach, describe, expect, it, vi } from "vitest";
import { createExamModeQueue, type ExamModeSignalReport } from "../src/examModeQueue";
import type { ExamModeSignalIn, ExamModeSignalOutcome } from "../src/coreClientExamMode";

const SIGNAL: ExamModeSignalIn = { position: 3, question: "Q?", choices: ["a", "b"], picked: 0 };

/** Waits until the queue has no readings in memory. */
async function settle(pending: () => number): Promise<void> {
  for (let i = 0; i < 100 && pending() > 0; i++) await new Promise((r) => setTimeout(r, 0));
}

/** A send that answers the given statuses in order; each call counts as one POST. */
function scripted(...steps: (number | Error)[]) {
  const calls: ExamModeSignalIn[] = [];
  const send = vi.fn(async (signal: ExamModeSignalIn): Promise<ExamModeSignalOutcome> => {
    calls.push(signal);
    const step = steps.shift();
    if (step instanceof Error) throw step;
    return { status: step ?? 202 };
  });
  return { send, calls };
}

/** Runs one reading through the queue and returns what was reported and how many POSTs were made. */
async function run(...steps: (number | Error)[]) {
  const reports: ExamModeSignalReport[] = [];
  const { send, calls } = scripted(...steps);
  const delay = vi.fn(async (_ms: number) => undefined);
  const queue = createExamModeQueue(send, (r) => reports.push(r), delay);
  queue.enqueue(SIGNAL);
  await settle(() => queue.pending());
  return { reports, sends: calls.length, delay, queue };
}

describe("examModeQueue", () => {
  const storage = { set: vi.fn(), get: vi.fn(), remove: vi.fn() };
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("sends a reading once and reports sent on success", async () => {
    const r = await run(202);
    expect(r.sends).toBe(1);
    expect(r.reports).toEqual([{ position: 3, outcome: "sent" }]);
    expect(r.queue.pending()).toBe(0);
  });

  it("retries once after a network error, then reports sent", async () => {
    const r = await run(new Error("network"), 202);
    expect(r.sends).toBe(2);
    expect(r.delay).toHaveBeenCalledTimes(1);
    expect(r.reports).toEqual([{ position: 3, outcome: "sent" }]);
  });

  it("retries a 500 once, then drops", async () => {
    const r = await run(500, 500);
    expect(r.sends).toBe(2);
    expect(r.reports).toEqual([{ position: 3, outcome: "dropped" }]);
    expect(r.queue.pending()).toBe(0);
  });

  it("does not retry 503 and drops it at once", async () => {
    const r = await run(503);
    expect(r.sends).toBe(1);
    expect(r.delay).not.toHaveBeenCalled();
    expect(r.reports).toEqual([{ position: 3, outcome: "dropped" }]);
  });

  it("reports 409 as ended with one send and no retry", async () => {
    const r = await run(409);
    expect(r.sends).toBe(1);
    expect(r.reports).toEqual([{ position: 3, outcome: "ended" }]);
  });

  it("drops a 4xx at once with no retry", async () => {
    const r = await run(422);
    expect(r.sends).toBe(1);
    expect(r.reports).toEqual([{ position: 3, outcome: "dropped" }]);
  });

  it("never writes chrome.storage and never calls console", async () => {
    vi.stubGlobal("chrome", { storage: { local: storage } });
    const consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    await run(202);
    await run(500, 500);
    await run(new Error("network"), 202);
    expect(storage.set).not.toHaveBeenCalled();
    expect(storage.get).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
    for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  });

  it("keeps readings in order and reports each once", async () => {
    const reports: ExamModeSignalReport[] = [];
    const { send } = scripted(202, 409);
    const queue = createExamModeQueue(send, (r) => reports.push(r), async () => undefined);
    queue.enqueue({ ...SIGNAL, position: 1 });
    queue.enqueue({ ...SIGNAL, position: 2 });
    await settle(() => queue.pending());
    expect(reports).toEqual([
      { position: 1, outcome: "sent" },
      { position: 2, outcome: "ended" },
    ]);
  });
});
