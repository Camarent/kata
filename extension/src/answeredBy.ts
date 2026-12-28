/**
 * The answered-by record of each cloud level: the setup that answered the last call of the level, or the tries
 * that all failed. One local storage item per level; a newer save replaces the older one.
 */

import { CLOUD_LEVELS, type CloudLevel } from "./cloudSetups";
import { isRecord } from "./neutral";
import type { StorageArea } from "./tokenStore";

/** The reasons a stored try can carry. Each one has a phrase in ui/answeredByStrings.ts. */
export const TRY_REASONS = [
  "no_credit",
  "key_rejected",
  "offline",
  "cloud_error",
  "no_vision",
  "model_not_found",
  "model_rejected",
  "too_large",
  "permission_missing",
] as const;

export type TryReason = (typeof TRY_REASONS)[number];

/** One try that did not answer: the setup, its model and the reason. */
export interface StoredTry {
  setupName: string;
  model: string;
  reason: TryReason;
}

/** The entry that answered; because is the first try that did not answer, or null when the first entry answered. */
export interface AnsweredRecord {
  kind: "answered";
  setupName: string;
  model: string;
  at: number;
  because: { setupName: string; reason: TryReason } | null;
}

/** Every tried setup of the level failed: the tries in order and the time of the failure. */
export interface FailedRecord {
  kind: "failed";
  tries: StoredTry[];
  at: number;
}

export type LevelAnswer = AnsweredRecord | FailedRecord;

/** The stored answer of each level; a level with no stored answer has no key. */
export type AnsweredByLevels = Partial<Record<CloudLevel, LevelAnswer>>;

/** Storage key of the answer of one cloud level. */
export function answeredByStorageKey(level: CloudLevel): string {
  return `answeredBy.${level}`;
}

export async function saveAnsweredBy(area: StorageArea, level: CloudLevel, answer: LevelAnswer): Promise<void> {
  await area.set({ [answeredByStorageKey(level)]: answer });
}

export function isTryReason(value: unknown): value is TryReason {
  return TRY_REASONS.some((reason) => reason === value);
}

function isStoredTry(value: unknown): value is StoredTry {
  return (
    isRecord(value) &&
    typeof value.setupName === "string" &&
    typeof value.model === "string" &&
    isTryReason(value.reason)
  );
}

function isBecause(value: unknown): value is AnsweredRecord["because"] {
  return value === null || (isRecord(value) && typeof value.setupName === "string" && isTryReason(value.reason));
}

function isLevelAnswer(value: unknown): value is LevelAnswer {
  if (!isRecord(value) || typeof value.at !== "number") return false;
  if (value.kind === "answered") {
    return typeof value.setupName === "string" && typeof value.model === "string" && isBecause(value.because);
  }
  if (value.kind === "failed") return Array.isArray(value.tries) && value.tries.every(isStoredTry);
  return false;
}

/** The stored answer of one level, or null when none is stored or the stored value is malformed. */
export async function loadAnsweredBy(area: StorageArea, level: CloudLevel): Promise<LevelAnswer | null> {
  const key = answeredByStorageKey(level);
  const items = await area.get(key);
  const value: unknown = items[key];
  return isLevelAnswer(value) ? value : null;
}

/** The stored answers of every cloud level; a level with no valid stored answer has no key. */
export async function loadAnsweredByLevels(area: StorageArea): Promise<AnsweredByLevels> {
  const levels: AnsweredByLevels = {};
  for (const level of CLOUD_LEVELS) {
    const answer = await loadAnsweredBy(area, level);
    if (answer !== null) levels[level] = answer;
  }
  return levels;
}
