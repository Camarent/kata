/** The first-run record: goal, model and first page steps, plus Skip. Stored in local storage. */

import type { StorageArea } from "./tokenStore";

export type FirstRunStep = "goal" | "model" | "firstPage";

export const FIRST_RUN_STEPS: readonly FirstRunStep[] = ["goal", "model", "firstPage"];

export interface FirstRunRecord {
  readonly steps: Readonly<Record<FirstRunStep, boolean>>;
  readonly skipped: boolean;
}

/** Storage key holding the first-run record as one object. */
export const FIRST_RUN_STORAGE_KEY = "firstRun";

const EMPTY_RECORD: FirstRunRecord = {
  steps: { goal: false, model: false, firstPage: false },
  skipped: false,
};

function isFirstRunRecord(value: unknown): value is FirstRunRecord {
  if (typeof value !== "object" || value === null) return false;
  const { steps, skipped } = value as { steps?: unknown; skipped?: unknown };
  if (typeof skipped !== "boolean" || typeof steps !== "object" || steps === null) return false;
  return FIRST_RUN_STEPS.every((step) => typeof (steps as Record<string, unknown>)[step] === "boolean");
}

/** The saved record, or undefined when none is stored or the stored value is not a record. */
export async function loadFirstRun(area: StorageArea): Promise<FirstRunRecord | undefined> {
  const items = await area.get(FIRST_RUN_STORAGE_KEY);
  const value: unknown = items[FIRST_RUN_STORAGE_KEY];
  return isFirstRunRecord(value) ? value : undefined;
}

/** Finished when Skip was used or all three steps are done. */
export function isFirstRunFinished(record: FirstRunRecord): boolean {
  return record.skipped || FIRST_RUN_STEPS.every((step) => record.steps[step]);
}

/**
 * Starts the first run only for an account with no tracks and no stored record.
 * Returns the new record, or null when the run does not start (nothing is written then).
 */
export async function startFirstRun(area: StorageArea, trackCount: number): Promise<FirstRunRecord | null> {
  if (trackCount !== 0) return null;
  if ((await loadFirstRun(area)) !== undefined) return null;
  await saveFirstRun(area, EMPTY_RECORD);
  return EMPTY_RECORD;
}

/** Marks one step done. A done step stays done; the record is created when missing. */
export async function completeFirstRunStep(area: StorageArea, step: FirstRunStep): Promise<FirstRunRecord> {
  const current = (await loadFirstRun(area)) ?? EMPTY_RECORD;
  const next: FirstRunRecord = {
    ...current,
    steps: { ...current.steps, [step]: true },
  };
  await saveFirstRun(area, next);
  return next;
}

/** Skip: the first run is finished from now on. */
export async function skipFirstRun(area: StorageArea): Promise<FirstRunRecord> {
  const current = (await loadFirstRun(area)) ?? EMPTY_RECORD;
  const next: FirstRunRecord = { ...current, skipped: true };
  await saveFirstRun(area, next);
  return next;
}

async function saveFirstRun(area: StorageArea, record: FirstRunRecord): Promise<void> {
  await area.set({ [FIRST_RUN_STORAGE_KEY]: record });
}
