import { describe, expect, it, vi } from "vitest";
import { GRADE_READ_LIMIT, GRADE_READ_MS, waitForGrade, type GradeStatus } from "../src/ui/gradeWait";
import { assistantApi, dailyApi, type RequestRuntime } from "../src/cardRequests";

interface Reading {
  readonly status: GradeStatus;
}

/** A reader that answers the given statuses in order, then keeps answering the last one. */
function readerOf(...statuses: GradeStatus[]): { read: () => Promise<Reading>; reads: () => number } {
  let calls = 0;
  return {
    read: async () => {
      const status = statuses[Math.min(calls, statuses.length - 1)] ?? "pending";
      calls += 1;
      return { status };
    },
    reads: () => calls,
  };
}

/** A delay that records each wait and resolves at once: no real timer runs. */
function instantDelay(): { delay: (ms: number) => Promise<void>; waits: () => number[] } {
  const waits: number[] = [];
  return {
    delay: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    waits: () => waits,
  };
}

describe("waitForGrade", () => {
  it("returns graded at the first graded reading, with the reading", async () => {
    const reader = readerOf("pending", "pending", "graded");
    const timer = instantDelay();
    const outcome = await waitForGrade(reader.read, { delay: timer.delay, isGone: () => false });
    expect(outcome).toEqual({ kind: "graded", reading: { status: "graded" } });
    expect(reader.reads()).toBe(3);
  });

  it("spaces the reads by the fixed wait", async () => {
    const reader = readerOf("pending", "graded");
    const timer = instantDelay();
    await waitForGrade(reader.read, { delay: timer.delay, isGone: () => false });
    expect(timer.waits()).toEqual([GRADE_READ_MS]);
  });

  it("returns failed when the grade failed", async () => {
    const reader = readerOf("failed");
    const outcome = await waitForGrade(reader.read, { delay: instantDelay().delay, isGone: () => false });
    expect(outcome).toEqual({ kind: "failed", reading: { status: "failed" } });
  });

  it("returns waiting after the fixed number of reads when the grade stays pending", async () => {
    const reader = readerOf("pending");
    const outcome = await waitForGrade(reader.read, { delay: instantDelay().delay, isGone: () => false });
    expect(outcome).toEqual({ kind: "waiting" });
    expect(reader.reads()).toBe(GRADE_READ_LIMIT);
  });

  it("makes no read and returns waiting when the screen is already gone", async () => {
    const reader = readerOf("graded");
    const outcome = await waitForGrade(reader.read, { delay: instantDelay().delay, isGone: () => true });
    expect(outcome).toEqual({ kind: "waiting" });
    expect(reader.reads()).toBe(0);
  });

  it("stops reading when the screen goes away between two reads", async () => {
    const reader = readerOf("pending", "pending", "graded");
    let gone = false;
    const delay = vi.fn((): Promise<void> => {
      gone = true;
      return Promise.resolve();
    });
    const outcome = await waitForGrade(reader.read, { delay, isGone: () => gone });
    expect(outcome).toEqual({ kind: "waiting" });
    expect(reader.reads()).toBe(1);
  });

  it("rejects with the read error", async () => {
    const read = async (): Promise<Reading> => {
      throw new Error("core is down");
    };
    await expect(waitForGrade(read, { delay: instantDelay().delay, isGone: () => false })).rejects.toThrow(
      "core is down",
    );
  });
});

describe("the grade calls of the card requests", () => {
  function runtimeReplying(data: unknown): { runtime: RequestRuntime; sent: () => unknown } {
    const send = vi.fn(async (_message: unknown) => ({ ok: true, data }));
    return {
      runtime: { sendMessage: send },
      sent: () => send.mock.calls[0]?.[0],
    };
  }

  it("the daily grade call binds panel:studyGrade with the job id", async () => {
    const { runtime, sent } = runtimeReplying({ ask_id: 7, quote: "", status: "pending", verdict: null });
    await dailyApi(runtime).getStudyGrade(7);
    expect(sent()).toEqual({ type: "panel:studyGrade", jobId: 7 });
  });

  it("the assistant grade call binds panel:studyGrade with the job id", async () => {
    const { runtime, sent } = runtimeReplying({ ask_id: 8, quote: "", status: "graded", verdict: "wrong" });
    await assistantApi(runtime).getStudyGrade?.(8);
    expect(sent()).toEqual({ type: "panel:studyGrade", jobId: 8 });
  });

  it("the assistant quiz call binds panel:studyQuiz with the quiz id", async () => {
    const { runtime, sent } = runtimeReplying({ id: 3, items: [] });
    await assistantApi(runtime).getStudyQuiz?.(3);
    expect(sent()).toEqual({ type: "panel:studyQuiz", quizId: 3 });
  });
});
