import { describe, expect, it } from "vitest";
import {
  completeFirstRunStep,
  isFirstRunFinished,
  loadFirstRun,
  skipFirstRun,
  startFirstRun,
} from "../src/firstRun";
import type { StorageArea } from "../src/tokenStore";

/** In-memory local storage: a real StorageArea with no browser behind it. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea & { values: Map<string, unknown> } {
  const values = new Map<string, unknown>(Object.entries(initial));
  return {
    values,
    async get(key: string): Promise<Record<string, unknown>> {
      return values.has(key) ? { [key]: values.get(key) } : {};
    },
    async set(items: Record<string, unknown>): Promise<void> {
      for (const [key, value] of Object.entries(items)) values.set(key, value);
    },
    async remove(key: string): Promise<void> {
      values.delete(key);
    },
  };
}

describe("startFirstRun", () => {
  it("starts_for_an_account_with_no_tracks_and_no_record", async () => {
    const area = memoryArea();
    const record = await startFirstRun(area, 0);
    expect(record).not.toBeNull();
    expect(record && isFirstRunFinished(record)).toBe(false);
    expect(await loadFirstRun(area)).toEqual(record);
  });

  it("does_not_start_for_an_account_with_tracks", async () => {
    const area = memoryArea();
    expect(await startFirstRun(area, 1)).toBeNull();
    expect(await loadFirstRun(area)).toBeUndefined();
  });

  it("does_not_start_again_when_a_record_is_already_stored", async () => {
    const area = memoryArea();
    await startFirstRun(area, 0);
    await completeFirstRunStep(area, "goal");
    expect(await startFirstRun(area, 0)).toBeNull();
    expect((await loadFirstRun(area))?.steps.goal).toBe(true);
  });

  it("does_not_start_over_a_finished_record", async () => {
    const area = memoryArea();
    await startFirstRun(area, 0);
    await skipFirstRun(area);
    expect(await startFirstRun(area, 0)).toBeNull();
    expect(await loadFirstRun(area)).toMatchObject({ skipped: true });
  });
});

describe("first-run steps", () => {
  it("keeps_a_done_step_done_when_another_step_completes", async () => {
    const area = memoryArea();
    await startFirstRun(area, 0);
    await completeFirstRunStep(area, "goal");
    const record = await completeFirstRunStep(area, "model");
    expect(record.steps).toEqual({ goal: true, model: true, firstPage: false });
  });

  it("keeps_a_step_done_when_it_is_completed_twice", async () => {
    const area = memoryArea();
    await completeFirstRunStep(area, "firstPage");
    const record = await completeFirstRunStep(area, "firstPage");
    expect(record.steps.firstPage).toBe(true);
  });

  it("is_not_finished_until_all_three_steps_are_done", async () => {
    const area = memoryArea();
    await completeFirstRunStep(area, "goal");
    await completeFirstRunStep(area, "model");
    const record = await loadFirstRun(area);
    expect(record && isFirstRunFinished(record)).toBe(false);
  });

  it("is_finished_when_all_three_steps_are_done", async () => {
    const area = memoryArea();
    await completeFirstRunStep(area, "goal");
    await completeFirstRunStep(area, "model");
    const record = await completeFirstRunStep(area, "firstPage");
    expect(isFirstRunFinished(record)).toBe(true);
  });
});

describe("skipFirstRun", () => {
  it("is_finished_after_skip_with_no_step_done", async () => {
    const area = memoryArea();
    const record = await skipFirstRun(area);
    expect(record.steps).toEqual({ goal: false, model: false, firstPage: false });
    expect(isFirstRunFinished(record)).toBe(true);
  });

  it("keeps_steps_already_done_when_skipped", async () => {
    const area = memoryArea();
    await completeFirstRunStep(area, "goal");
    const record = await skipFirstRun(area);
    expect(record.steps.goal).toBe(true);
    expect(isFirstRunFinished(record)).toBe(true);
  });
});

describe("storage round trip", () => {
  it("reads_a_finished_record_back_as_finished", async () => {
    const area = memoryArea();
    await completeFirstRunStep(area, "goal");
    await completeFirstRunStep(area, "model");
    await completeFirstRunStep(area, "firstPage");
    const stored = await loadFirstRun(area);
    expect(stored && isFirstRunFinished(stored)).toBe(true);
  });

  it("reads_a_skipped_record_back_as_finished", async () => {
    const area = memoryArea();
    await skipFirstRun(area);
    const stored = await loadFirstRun(area);
    expect(stored && isFirstRunFinished(stored)).toBe(true);
  });

  it("reads_an_invalid_stored_value_as_no_record", async () => {
    const area = memoryArea({ firstRun: { steps: "goal", skipped: 1 } });
    expect(await loadFirstRun(area)).toBeUndefined();
    expect(await startFirstRun(area, 0)).not.toBeNull();
  });
});
