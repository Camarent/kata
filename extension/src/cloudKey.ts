import { ANTHROPIC_BASE_URL } from "./config";
import type { StorageArea } from "./tokenStore";

/** Storage key holding the cloud key as one value. Kept in local storage only, never synced. */
const CLOUD_KEY_STORAGE_KEY = "cloudKey";

/** Characters shown at the start of a masked key. */
const MASK_HEAD_CHARS = 7;

/** Characters shown at the end of a masked key. */
const MASK_TAIL_CHARS = 4;

/** The user's own Anthropic key and the API origin it is sent to. Never log apiKey. */
export interface StoredCloudKey {
  apiKey: string;
  baseUrl: string;
}

/** True when value has the stored cloud key shape (string apiKey and baseUrl). */
function isStoredCloudKey(value: unknown): value is StoredCloudKey {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.apiKey === "string" && typeof v.baseUrl === "string";
}

/** Returns the stored cloud key, or null when none is stored or the value is malformed. */
export async function loadCloudKey(area: StorageArea): Promise<StoredCloudKey | null> {
  const items = await area.get(CLOUD_KEY_STORAGE_KEY);
  const value: unknown = items[CLOUD_KEY_STORAGE_KEY];
  return isStoredCloudKey(value) ? value : null;
}

/** True when value parses as an absolute URL with the https scheme. */
function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Writes the cloud key, replacing any earlier one. baseUrl defaults to ANTHROPIC_BASE_URL.
 * Throws on an empty key or a baseUrl that is not https, so the key never goes out in clear text.
 */
export async function saveCloudKey(
  area: StorageArea,
  apiKey: string,
  baseUrl: string = ANTHROPIC_BASE_URL,
): Promise<void> {
  if (apiKey === "") throw new Error("cloud key is empty; enter the Anthropic key to save");
  if (!isHttpsUrl(baseUrl)) throw new Error("cloud base URL must be an https URL; the key is not saved");
  const stored: StoredCloudKey = { apiKey, baseUrl };
  await area.set({ [CLOUD_KEY_STORAGE_KEY]: stored });
}

/** Removes the stored cloud key. Does nothing when none is stored. */
export async function clearCloudKey(area: StorageArea): Promise<void> {
  await area.remove(CLOUD_KEY_STORAGE_KEY);
}

/** Shows the first 7 and last 4 characters of a key. Keys of 11 characters or fewer show no part of the key. */
export function maskKey(key: string): string {
  if (key.length <= MASK_HEAD_CHARS + MASK_TAIL_CHARS) return "***";
  return `${key.slice(0, MASK_HEAD_CHARS)}...${key.slice(-MASK_TAIL_CHARS)}`;
}
