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
