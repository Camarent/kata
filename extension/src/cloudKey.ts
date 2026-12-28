import { ANTHROPIC_BASE_URL } from "./config";
import { checkCloudSettings, KIND_DEFAULTS } from "./cloudSetups";
import type { CloudKind } from "./neutral";
import type { StorageArea } from "./tokenStore";

export { KIND_DEFAULTS, maskKey } from "./cloudSetups";

/** Storage key holding the cloud key as one value. Kept in local storage only, never synced. */
const CLOUD_KEY_STORAGE_KEY = "cloudKey";

/** Which provider a key is for and the model it calls. */
interface CloudTarget {
  kind: CloudKind;
  model: string;
}

/** The user's own cloud key, the API origin it is sent to, and the provider and model it is for. Never log apiKey. */
export interface StoredCloudKey extends CloudTarget {
  apiKey: string;
  baseUrl: string;
}

/** The value written before kind and model existed: always an Anthropic key. */
interface LegacyCloudKey {
  apiKey: string;
  baseUrl: string;
}

/** True when value is one of the known cloud kinds. */
function isCloudKind(value: unknown): value is CloudKind {
  return value === "anthropic" || value === "openai";
}

/** True when value has the current stored cloud key shape. */
function isStoredCloudKey(value: unknown): value is StoredCloudKey {
  return (
    typeof value === "object" &&
    value !== null &&
    "apiKey" in value &&
    "baseUrl" in value &&
    "kind" in value &&
    "model" in value &&
    typeof value.apiKey === "string" &&
    typeof value.baseUrl === "string" &&
    isCloudKind(value.kind) &&
    typeof value.model === "string"
  );
}

/** True when value has the old cloud key shape: string apiKey and baseUrl, no kind. */
function isLegacyCloudKey(value: unknown): value is LegacyCloudKey {
  return (
    typeof value === "object" &&
    value !== null &&
    "apiKey" in value &&
    "baseUrl" in value &&
    !("kind" in value) &&
    typeof value.apiKey === "string" &&
    typeof value.baseUrl === "string"
  );
}

/**
 * Returns the stored cloud key, or null when none is stored or the value is malformed.
 * An old value without kind and model is rewritten once in the current shape as anthropic.
 */
export async function loadCloudKey(
  area: StorageArea,
): Promise<StoredCloudKey | null> {
  const items = await area.get(CLOUD_KEY_STORAGE_KEY);
  const value: unknown = items[CLOUD_KEY_STORAGE_KEY];
  if (isStoredCloudKey(value)) return value;
  if (!isLegacyCloudKey(value)) return null;
  const migrated: StoredCloudKey = {
    apiKey: value.apiKey,
    baseUrl: value.baseUrl,
    kind: "anthropic",
    model: KIND_DEFAULTS.anthropic.model,
  };
  await area.set({ [CLOUD_KEY_STORAGE_KEY]: migrated });
  return migrated;
}

/**
 * Writes the cloud key, replacing any earlier one. baseUrl defaults to ANTHROPIC_BASE_URL;
 * target defaults to the anthropic kind and its default model. Throws when the key must not be saved.
 */
export async function saveCloudKey(
  area: StorageArea,
  apiKey: string,
  baseUrl: string = ANTHROPIC_BASE_URL,
  target: CloudTarget = { kind: "anthropic", model: KIND_DEFAULTS.anthropic.model },
): Promise<void> {
  checkCloudSettings(target.kind, apiKey, baseUrl);
  const stored: StoredCloudKey = {
    apiKey,
    baseUrl,
    kind: target.kind,
    model: target.model,
  };
  await area.set({ [CLOUD_KEY_STORAGE_KEY]: stored });
}

/** Removes the stored cloud key. Does nothing when none is stored. */
export async function clearCloudKey(area: StorageArea): Promise<void> {
  await area.remove(CLOUD_KEY_STORAGE_KEY);
}
