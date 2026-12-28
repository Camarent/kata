/**
 * Cloud setups fixtures for the route tests: one setup in both level lists, or no setup at all.
 * The entries carry the model the person chose; a route entry that names another model does not change it.
 */

import { saveLevel, saveSetup, type CloudSetup, type CloudSetups } from "../src/cloudSetups";
import type { StorageArea } from "../src/tokenStore";

export const SETUP_ID = "setup-main";

function setupOf(baseUrl: string): CloudSetup {
  return { id: SETUP_ID, name: "Main", kind: "openai", baseUrl, apiKey: "sk-test-key" };
}

/** The setups value: one setup, the model in both level lists. */
export function storedSetups(model: string, baseUrl: string): CloudSetups {
  const entry = { setupId: SETUP_ID, model, limitField: "max_tokens" as const, readsImages: null };
  return { setups: [setupOf(baseUrl)], levels: { quick: [entry], strong: [entry] } };
}

/** The id of the second setup of twoSetups. */
const SECOND_SETUP_ID = "setup-second";

/** Two setups, each at its own address, in both level lists: the first one is tried first. */
export function twoSetups(model: string, firstUrl: string, secondUrl: string): CloudSetups {
  const first = storedSetups(model, firstUrl);
  const second: CloudSetup = { ...setupOf(secondUrl), id: SECOND_SETUP_ID, name: "Second" };
  const entry = { setupId: SECOND_SETUP_ID, model, limitField: "max_tokens" as const, readsImages: null };
  return {
    setups: [...first.setups, second],
    levels: { quick: [...first.levels.quick, entry], strong: [...first.levels.strong, entry] },
  };
}

/** Stores the setups in a storage area, the way the panel saves them. */
export async function seedSetups(area: StorageArea, model: string, baseUrl: string): Promise<void> {
  await saveSetup(area, setupOf(baseUrl));
  await saveLevel(area, "quick", [{ setupId: SETUP_ID, model }]);
  await saveLevel(area, "strong", [{ setupId: SETUP_ID, model }]);
}

/** No stored setup: an empty list stands for no stored key. */
export const NO_SETUPS: CloudSetups = { setups: [], levels: { quick: [], strong: [] } };
