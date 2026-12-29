import { describe, expect, it, vi } from "vitest";
import { runConceptScan, type ConceptScanClient, type ConceptScanPage, type ScanChunkEvent } from "../src/conceptScan";
import type { JobStatus, ScanClassification, ScanExtractInput } from "../src/coreClient";
import { SCAN_CANCELLED } from "../src/config";
import { createScanSlots } from "../src/scanSlots";

/** A task that stays open until the test releases it; `started` resolves when it starts. */
function held(name: string, log: string[]) {
  let release: () => void = () => undefined;
  let markStarted: () => void = () => undefined;
  const open = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const task = async (): Promise<string> => {
    log.push(name);
    markStarted();
    await open;
    return name;
  };
  return { task, release, started };
}

describe("createScanSlots serves its waiters in order", () => {
  it("a waiter of the active tab goes before older waiters", async () => {
    // Arrange: one slot, held by tab 1; tab 2 is the active tab.
    const log: string[] = [];
    const slots = createScanSlots(1, async () => 2);
    const first = held("a", log);
    const older = held("b", log);
    const activeTabWaiter = held("c", log);
    const running = slots.run(1, first.task);
    const olderRun = slots.run(1, older.task);
    const activeRun = slots.run(2, activeTabWaiter.task);
    // Act
    first.release();
    await activeTabWaiter.started;
    // Assert
    expect(log).toEqual(["a", "c"]);
    activeTabWaiter.release();
    older.release();
    await Promise.all([running, olderRun, activeRun]);
    expect(log).toEqual(["a", "c", "b"]);
  });

  it("an aborted waiter never starts", async () => {
    // Arrange
    const log: string[] = [];
    const slots = createScanSlots(1, async () => undefined);
    const first = held("a", log);
    const aborted = held("b", log);
    const next = held("c", log);
    const controller = new AbortController();
    const running = slots.run(1, first.task);
    const abortedRun = slots.run(1, aborted.task, controller.signal);
    const nextRun = slots.run(1, next.task);
    // Act
    controller.abort();
    // Assert
    await expect(abortedRun).rejects.toThrow(SCAN_CANCELLED);
    first.release();
    await next.started;
    next.release();
    await Promise.all([running, nextRun]);
    expect(log).toEqual(["a", "c"]);
  });

  it("a failed task frees its slot", async () => {
    // Arrange: one slot; the first task fails once the test lets it.
    const slots = createScanSlots(1, async () => undefined);
    let fail: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      fail = resolve;
    });
    const failing = slots.run(1, async () => {
      await gate;
      throw new Error("boom");
    });
    const waiting = slots.run(1, async () => "b");
    // Act
    fail();
    // Assert
    await expect(failing).rejects.toThrow("boom");
    await expect(waiting).resolves.toBe("b");
  });

  it("a failed tab read serves the oldest waiter", async () => {
    // Arrange: the active-tab read fails, so the oldest waiter goes first.
    const log: string[] = [];
    const slots = createScanSlots(1, () => Promise.reject(new Error("no tab")));
    const first = held("a", log);
    const oldest = held("b", log);
    const newest = held("c", log);
    const running = slots.run(1, first.task);
    const oldestRun = slots.run(2, oldest.task);
    const newestRun = slots.run(1, newest.task);
    // Act
    first.release();
    await oldest.started;
    // Assert
    expect(log).toEqual(["a", "b"]);
    oldest.release();
    newest.release();
    await Promise.all([running, oldestRun, newestRun]);
  });

  it("never runs more tasks than the limit at once", async () => {
    // Arrange
    const log: string[] = [];
    const slots = createScanSlots(2, async () => undefined);
    const tasks = ["a", "b", "c"].map((name) => held(name, log));
    const runs = tasks.map((task) => slots.run(1, task.task));
    // Assert: the third task waits for a slot.
    await Promise.all([tasks[0]?.started, tasks[1]?.started]);
    expect(log).toEqual(["a", "b"]);
    // Act
    tasks[0]?.release();
    await tasks[2]?.started;
    tasks[1]?.release();
    tasks[2]?.release();
    await Promise.all(runs);
    expect(log).toEqual(["a", "b", "c"]);
  });
});

const CACHED: ScanClassification = { area_id: 3, topic_id: 7, area: "Networking", topic: "Transport", candidates: [] };
const PAGE: ConceptScanPage = {
  pageKey: "https://ex.test/slots",
  blocks: [
    { id: "0", text: "First block." },
    { id: "1", text: "Second block." },
  ],
};
const done = (output: Record<string, unknown>): JobStatus => ({ status: "done", topic: null, known: null, output });

/** A fake core whose extract jobs finish at once and count their starts. */
function instantClient() {
  const starts: number[] = [];
  const indexOfJob = new Map<number, number>();
  let nextId = 1;
  const client = {
    getClassification: async () => CACHED,
    scanClassify: async () => {
      throw new Error("classify job not expected: the page has a cached classification");
    },
    scanExtract: async (input: ScanExtractInput) => {
      const index = input.blocks.map((block) => block.id)[0] ?? -1;
      starts.push(index);
      indexOfJob.set(nextId, index);
      nextId += 1;
      return nextId - 1;
    },
    jobStatus: async (jobId: number): Promise<JobStatus> =>
      done({ areaId: 3, topicId: 7, blocks: [{ blockId: indexOfJob.get(jobId), concepts: [] }] }),
    cancelJob: async () => undefined,
  };
  return { client: client as unknown as ConceptScanClient, starts };
}

describe("a concept scan part waits for its slot", () => {
  it("a part waits until its slot is granted", async () => {
    // Arrange: the only slot is held by another page's job; the scan counts the parts that asked for a slot.
    const slots = createScanSlots(1, async () => undefined);
    const holder = held("other", []);
    const holding = slots.run(9, holder.task);
    const { client, starts } = instantClient();
    const events: ScanChunkEvent[] = [];
    let asked = 0;
    const scan = runConceptScan(client, PAGE, {
      pollMs: 0,
      maxWaitMs: 1000,
      onChunk: (event) => events.push(event),
      slot: (job) => {
        asked += 1;
        return slots.run(1, job);
      },
    });
    await vi.waitFor(() => expect(asked).toBe(2));
    // Assert: both parts wait; no job starts and no part reports running.
    expect(starts).toEqual([]);
    expect(events.some((event) => event.state === "running")).toBe(false);
    // Act
    holder.release();
    await holding;
    await scan;
    // Assert
    expect(events.filter((event) => event.state === "running")).toHaveLength(2);
    expect(starts).toEqual([0, 1]);
  });
});
