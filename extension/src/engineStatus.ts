/** Last engine that answered, and why an engine was missing, for the status line. Stored in local storage. */

import { isRecord, type EngineName } from "./neutral";
import type { StorageArea } from "./tokenStore";

/**
 * Why no engine could run: the local server, the cloud key, the cloud host permission, the local host
 * permission, or both engines.
 */
export type EngineMissing = "local" | "cloud" | "both" | "permission" | "local_permission" | "images";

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
export const ENGINE_MISSING_STORAGE_KEY = "engineMissing";

function isEngineMissing(value: unknown): value is EngineMissing {
  return (
    value === "local" || value === "cloud" || value === "both" || value === "permission" || value === "local_permission" || value === "images"
  );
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

/** The model level the local server did not list, and the model name used in its place. */
export interface ModelFallback {
  chosen: string;
  used: string;
}

/** Storage key holding the model fallback of the last local call, as one value. */
const MODEL_FALLBACK_STORAGE_KEY = "modelFallback";

function isModelFallback(value: unknown): value is ModelFallback {
  return isRecord(value) && typeof value.chosen === "string" && typeof value.used === "string";
}

/** Saves the model fallback of the last local call, or null when the chosen model was found. */
export async function saveModelFallback(area: StorageArea, fallback: ModelFallback | null): Promise<void> {
  await area.set({ [MODEL_FALLBACK_STORAGE_KEY]: fallback });
}

/** The saved model fallback, or null when none is stored or the stored value is malformed. */
export async function loadModelFallback(area: StorageArea): Promise<ModelFallback | null> {
  const items = await area.get(MODEL_FALLBACK_STORAGE_KEY);
  const value: unknown = items[MODEL_FALLBACK_STORAGE_KEY];
  return isModelFallback(value) ? { chosen: value.chosen, used: value.used } : null;
}
