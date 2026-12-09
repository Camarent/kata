/** The user's engine order: Automatic | Local first | Cloud first. Stored in local storage. */

import type { StorageArea } from "./tokenStore";

export type EngineOrder = "auto" | "local" | "cloud";

/** Storage key holding the engine order as one string. */
const ENGINE_ORDER_STORAGE_KEY = "engineOrder";

function isEngineOrder(value: unknown): value is EngineOrder {
  return value === "auto" || value === "local" || value === "cloud";
}

/** The saved engine order; a missing or unknown stored value reads as "auto". */
export async function loadEngineOrder(area: StorageArea): Promise<EngineOrder> {
  const items = await area.get(ENGINE_ORDER_STORAGE_KEY);
  const value: unknown = items[ENGINE_ORDER_STORAGE_KEY];
  return isEngineOrder(value) ? value : "auto";
}

export async function saveEngineOrder(area: StorageArea, order: EngineOrder): Promise<void> {
  await area.set({ [ENGINE_ORDER_STORAGE_KEY]: order });
}
