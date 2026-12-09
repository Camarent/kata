import { ANTHROPIC_BASE_URL, OPENAI_BASE_URL } from "./config";
import { isLoopbackHost } from "./loopbackHost";
import type { CloudKind } from "./neutral";
import type { StorageArea } from "./tokenStore";

/** Storage key holding the cloud key as one value. Kept in local storage only, never synced. */
const CLOUD_KEY_STORAGE_KEY = "cloudKey";

/** Characters shown at the start of a masked key. */
const MASK_HEAD_CHARS = 7;

/** Characters shown at the end of a masked key. */
const MASK_TAIL_CHARS = 4;

/** Default model and API base URL per cloud kind. The anthropic model is the one the add-on's cloud test call names. */
export const KIND_DEFAULTS: Readonly<Record<CloudKind, { model: string; baseUrl: string }>> = {
  anthropic: { model: "claude-haiku-4-5", baseUrl: ANTHROPIC_BASE_URL },
  openai: { model: "gpt-4o-mini", baseUrl: OPENAI_BASE_URL },
};

/** Which provider a key is for and the model it calls. */
export interface CloudTarget {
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

/** Parses value as an absolute URL, or returns null. */
function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Throws when the key must not be saved. Anthropic: a non-empty key and an https base URL.
 * OpenAI: https, or http to a loopback host only; an empty key only for a loopback host.
 * Messages never carry the key.
 */
function checkCloudSettings(
  kind: CloudKind,
  apiKey: string,
  baseUrl: string,
): void {
  const url = parseUrl(baseUrl);
  if (kind === "anthropic") {
    if (apiKey === "")
      throw new Error("cloud key is empty; enter the Anthropic key to save");
    if (url?.protocol !== "https:")
      throw new Error(
        "cloud base URL must be an https URL; the key is not saved",
      );
    return;
  }
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) {
    throw new Error(
      "cloud base URL must be an http or https URL; the key is not saved",
    );
  }
  const loopback = isLoopbackHost(url.hostname);
  if (url.protocol === "http:" && !loopback) {
    throw new Error(
      "cloud base URL must be https unless it is a loopback host; the key is not saved",
    );
  }
  if (apiKey === "" && !loopback)
    throw new Error("cloud key is empty; enter the OpenAI key to save");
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

/** Shows the first 7 and last 4 characters of a key. Keys of 11 characters or fewer show no part of the key. */
export function maskKey(key: string): string {
  if (key.length <= MASK_HEAD_CHARS + MASK_TAIL_CHARS) return "***";
  return `${key.slice(0, MASK_HEAD_CHARS)}...${key.slice(-MASK_TAIL_CHARS)}`;
}
