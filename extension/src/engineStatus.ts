/** Last engine that answered, and why an engine was missing, for the status line. Stored in local storage. */

import { isRecord, type EngineName } from "./neutral";
import type { StorageArea } from "./tokenStore";

/** Why no engine could run: the local server, the cloud key, the cloud host permission, or both engines. */
export type EngineMissing = "local" | "cloud" | "both" | "permission";

export interface LastEngine {
  engine: EngineName;
  /** Clock time in milliseconds when the engine answered. */
  at: number;
}

/** Storage key holding the last engine as one value. */
const LAST_ENGINE_STORAGE_KEY = "lastEngine";

function isLastEngine(value: unknown): value is LastEngine {
  return (
    isRecord(value) &&
    (value.engine === "local" || value.engine === "cloud") &&
    typeof value.at === "number"
  );
}

export async function saveLastEngine(area: StorageArea, last: LastEngine): Promise<void> {
  await area.set({ [LAST_ENGINE_STORAGE_KEY]: { engine: last.engine, at: last.at } });
}

/** The saved last engine, or null when none is stored or the stored value is malformed. */
export async function loadLastEngine(area: StorageArea): Promise<LastEngine | null> {
  const items = await area.get(LAST_ENGINE_STORAGE_KEY);
  const value: unknown = items[LAST_ENGINE_STORAGE_KEY];
  return isLastEngine(value) ? { engine: value.engine, at: value.at } : null;
}

/** Storage key holding the missing note of the last failed call, as one value. */
const ENGINE_MISSING_STORAGE_KEY = "engineMissing";

function isEngineMissing(value: unknown): value is EngineMissing {
  return value === "local" || value === "cloud" || value === "both" || value === "permission";
}

/** Saves the missing note of the last call: the reason no engine ran, or null when the last call did not fail for it. */
export async function saveEngineMissing(area: StorageArea, missing: EngineMissing | null): Promise<void> {
  await area.set({ [ENGINE_MISSING_STORAGE_KEY]: missing });
}

/** The saved missing note, or null when none is stored or the stored value is malformed. */
export async function loadEngineMissing(area: StorageArea): Promise<EngineMissing | null> {
  const items = await area.get(ENGINE_MISSING_STORAGE_KEY);
  const value: unknown = items[ENGINE_MISSING_STORAGE_KEY];
  return isEngineMissing(value) ? value : null;
}
