import { REQUEST_TIMEOUT_MS } from "./config";
import { isLoopbackHost } from "./loopbackHost";
import { hasHostPermission, type HostPermissionsApi } from "./localModelPermission";
import { defaultModelTable, TASK_CLASSES, type ModelTable } from "./modelLevels";
import type { StorageArea } from "./tokenStore";

export { isLoopbackHost };

/** Storage key holding the local model settings as one value. */
const LOCAL_MODEL_KEY = "kata.localModel";

/** Port of the default local model server (Ollama). */
const DEFAULT_PORT = 11434;

/** Schemes the local model server may be reached with. */
const LOCAL_MODEL_SCHEMES = ["http", "https"] as const;

/** One scheme from LOCAL_MODEL_SCHEMES. */
type LocalModelScheme = (typeof LOCAL_MODEL_SCHEMES)[number];

/**
 * Local model server settings. host is any hostname or IP; models maps each task class to its model level.
 */
export interface LocalModelSettings {
  scheme: LocalModelScheme;
  host: string;
  port: number;
  models: ModelTable;
}

/** Settings used when none are stored or the stored value is malformed. */
export const DEFAULT_LOCAL_MODEL_SETTINGS: LocalModelSettings = {
  scheme: "http",
  host: "127.0.0.1",
  port: DEFAULT_PORT,
  models: defaultModelTable(),
};

/** A full table: every task class from the stored value when it is a non-empty string, else its default. */
function normalizeModels(value: unknown): ModelTable {
  const stored: Record<string, unknown> =
    typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const table = defaultModelTable();
  for (const taskClass of TASK_CLASSES) {
    const level = Object.prototype.hasOwnProperty.call(stored, taskClass)
      ? stored[taskClass]
      : undefined;
    if (typeof level === "string" && level !== "") table[taskClass] = level;
  }
  return table;
}

/** Result of probing the local model server. errorText is a fixed reason, never a URL or host. */
export type ProbeResult =
  { ok: true; model: string } | { ok: false; errorText: string };

/** Result of splitting a typed host box value: scheme is null when the input had no scheme. */
interface HostInput {
  scheme: LocalModelScheme | null;
  host: string;
}

/** Probe errorText when the server accepts no answer within REQUEST_TIMEOUT_MS. */
const PROBE_TIMEOUT_TEXT = "local model server did not answer in time";

/** Probe errorText when the request fails before any answer (nothing listens, or the connection drops). */
const PROBE_OFFLINE_TEXT = "local model server is offline";

/** Probe errorText when the host name cannot be resolved. */
const PROBE_HOST_NOT_FOUND_TEXT = "local model host could not be found";

/** Probe errorText when the host actively refuses the connection. */
const PROBE_REFUSED_TEXT = "local model server refused the connection";

/** Probe errorText when a request fails and the browser has not granted the host permission. */
export const PROBE_NOT_GRANTED_TEXT = "Access to this host is not granted";

/** Label of the console error logged for every probe request that fails before an answer, other than a timeout. */
const PROBE_FAILED_LOG_LABEL = "local model probe failed:";

/** Probe errorText when the settings fail validation; no request is sent. */
const PROBE_INVALID_TEXT = "local model settings are invalid";

/** Probe errorText when the server answers with an empty model list. */
const PROBE_NO_MODEL_TEXT = "local model server has no model loaded";

/** Matches a typed "scheme://" prefix. */
const SCHEME_PREFIX = /^([a-z][a-z0-9+.-]*):\/\//i;

/** Default tag a server adds to a model name when none was typed. */
const LATEST_TAG = ":latest";

/**
 * Returns the server id the typed name stands for, or null. A typed name matches an id equal to
 * it, to it plus LATEST_TAG, or to it with a trailing LATEST_TAG removed.
 */
export function matchModelId(ids: readonly string[], typedName: string): string | null {
  const bare = typedName.endsWith(LATEST_TAG)
    ? typedName.slice(0, -LATEST_TAG.length)
    : typedName;
  const candidates = [typedName, typedName + LATEST_TAG, bare];
  for (const candidate of candidates) {
    if (ids.includes(candidate)) return candidate;
  }
  return null;
}

/** True when port is an integer TCP port from 1 to 65535. */
function isValidPort(port: unknown): port is number {
  return (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
  );
}

/** True when scheme is one of LOCAL_MODEL_SCHEMES. */
function isLocalModelScheme(scheme: unknown): scheme is LocalModelScheme {
  return (LOCAL_MODEL_SCHEMES as readonly unknown[]).includes(scheme);
}

/**
 * A settings value the local model refuses. Its message is fixed copy written in this module, so the
 * panel may show it; any other thrown error goes through userMessage instead.
 */
export class LocalModelSettingsError extends Error {}

/**
 * Splits a typed host box value such as "https://nas.lan" into scheme and host.
 * A bare host gives scheme null. Throws when the typed scheme is not http or https.
 */
export function parseHostInput(input: string): HostInput {
  const trimmed = input.trim();
  const match = SCHEME_PREFIX.exec(trimmed);
  if (match === null) return { scheme: null, host: trimmed };
  const scheme = (match[1] ?? "").toLowerCase();
  if (!isLocalModelScheme(scheme)) {
    throw new LocalModelSettingsError("local model scheme must be http or https");
  }
  return { scheme, host: trimmed.slice(match[0].length) };
}

/** Throws when host is empty, carries credentials or carries a path, query or fragment. */
function assertHost(host: string): void {
  if (host === "") {
    throw new LocalModelSettingsError("local model host must not be empty");
  }
  if (host.includes("@")) {
    throw new LocalModelSettingsError("local model host must not contain credentials");
  }
  if (/[/?#]/.test(host)) {
    throw new LocalModelSettingsError("local model host must not contain a path");
  }
  if (host.includes("[") !== host.includes("]")) {
    throw new LocalModelSettingsError("local model host has unbalanced brackets");
  }
  // A wildcard would make the origin request cover every site, not one server.
  if (host.includes("*")) {
    throw new LocalModelSettingsError("local model host must not contain a wildcard");
  }
}

/** Throws when settings would send requests to a bad scheme, host or port. */
export function assertSettings(settings: LocalModelSettings): void {
  if (!isLocalModelScheme(settings.scheme)) {
    throw new LocalModelSettingsError("local model scheme must be http or https");
  }
  assertHost(settings.host);
  if (!isValidPort(settings.port)) {
    throw new LocalModelSettingsError("local model port must be an integer from 1 to 65535");
  }
}

/** Stored keys that earlier versions wrote and this version no longer reads. */
const RETIRED_KEYS = ["useLocalModel", "modelName"] as const;

/**
 * Rewrites the stored object without the retired keys, keeping every other stored field as it is
 * (invalid values included). A failed write is ignored: the in-memory settings stay usable and the
 * next load tries again.
 */
async function dropRetiredKeys(area: StorageArea, stored: Record<string, unknown>): Promise<void> {
  const rest = { ...stored };
  for (const key of RETIRED_KEYS) delete rest[key];
  try {
    await area.set({ [LOCAL_MODEL_KEY]: rest });
  } catch {
    // Storage refused the write: keep the in-memory settings; the keys are dropped on a later load.
  }
}

/**
 * Returns the stored settings, or the defaults when none are stored or the value is unsafe or malformed.
 * Retired keys (useLocalModel, modelName) are dropped here: the stored value is rewritten once without
 * them, and host and port are kept. Later loads find no such key and write nothing.
 */
export async function loadLocalModelSettings(
  area: StorageArea,
): Promise<LocalModelSettings> {
  const items = await area.get(LOCAL_MODEL_KEY);
  const value: unknown = items[LOCAL_MODEL_KEY];
  if (typeof value !== "object" || value === null)
    return { ...DEFAULT_LOCAL_MODEL_SETTINGS };
  const v = value as Record<string, unknown>;
  const built: LocalModelSettings = {
    scheme: isLocalModelScheme(v.scheme)
      ? v.scheme
      : DEFAULT_LOCAL_MODEL_SETTINGS.scheme,
    host:
      typeof v.host === "string" ? v.host : DEFAULT_LOCAL_MODEL_SETTINGS.host,
    port: isValidPort(v.port) ? v.port : DEFAULT_PORT,
    models: normalizeModels(v.models),
  };
  let settings: LocalModelSettings;
  try {
    assertSettings(built);
    settings = built;
  } catch {
    settings = { ...DEFAULT_LOCAL_MODEL_SETTINGS };
  }
  if (RETIRED_KEYS.some((key) => key in v)) await dropRetiredKeys(area, v);
  return settings;
}

/** Validates and writes the settings, replacing any earlier ones. Throws on a bad scheme, host or port. */
export async function saveLocalModelSettings(
  area: StorageArea,
  settings: LocalModelSettings,
): Promise<void> {
  assertSettings(settings);
  await area.set({
    [LOCAL_MODEL_KEY]: {
      scheme: settings.scheme,
      host: settings.host,
      port: settings.port,
      models: normalizeModels(settings.models),
    },
  });
}

/** Builds the URL of `path` on the local model server; IPv6 hosts get the brackets a URL needs. */
export function localModelUrl(settings: LocalModelSettings, path: string): string {
  const host = settings.host.includes(":")
    ? `[${settings.host.replace(/^\[|\]$/g, "")}]`
    : settings.host;
  return `${settings.scheme}://${host}:${settings.port}${path}`;
}

/** Builds the GET /v1/models URL. */
function modelsUrl(settings: LocalModelSettings): string {
  return localModelUrl(settings, "/v1/models");
}

/** Model ids from the OpenAI-style list shape { data: [{ id: string }] }; entries without an id are skipped. */
export function modelIds(value: unknown): string[] | null {
  if (typeof value !== "object" || value === null || !("data" in value))
    return null;
  const data: unknown = value.data;
  if (!Array.isArray(data)) return null;
  const ids: string[] = [];
  for (const entry of data) {
    if (typeof entry !== "object" || entry === null || !("id" in entry))
      continue;
    if (typeof entry.id === "string" && entry.id !== "") ids.push(entry.id);
  }
  return ids;
}

/** Error code of a fetch failure's cause (for example ENOTFOUND or ECONNREFUSED), or null. */
function causeCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("cause" in error))
    return null;
  const cause: unknown = error.cause;
  if (typeof cause !== "object" || cause === null || !("code" in cause))
    return null;
  return typeof cause.code === "string" ? cause.code : null;
}

/** Fixed errorText for a request that failed before any answer. */
function connectFailureText(error: unknown): string {
  const code = causeCode(error);
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return PROBE_HOST_NOT_FOUND_TEXT;
  }
  if (code === "ECONNREFUSED") return PROBE_REFUSED_TEXT;
  return PROBE_OFFLINE_TEXT;
}

/**
 * errorText for a request that failed before any answer. With permissions given and the host not granted,
 * the browser refused the request, so that text names the cause; a rejected permission check falls back to connectFailureText.
 */
async function fetchFailureText(
  error: unknown,
  settings: LocalModelSettings,
  permissions: Pick<HostPermissionsApi, "contains"> | undefined,
): Promise<string> {
  if (permissions !== undefined) {
    const granted = await hasHostPermission(permissions, settings).catch(() => true);
    if (!granted) return PROBE_NOT_GRANTED_TEXT;
  }
  return connectFailureText(error);
}

/**
 * Asks the local model server for its model list. Sends no request for invalid settings.
 * Returns a fixed errorText on any failure, so no host or URL reaches the panel.
 * The real error of a failed request is logged to the console, never returned in errorText.
 */
export async function probeModel(
  settings: LocalModelSettings,
  fetchFn: typeof fetch,
  permissions?: Pick<HostPermissionsApi, "contains">,
): Promise<ProbeResult> {
  try {
    assertSettings(settings);
  } catch {
    return { ok: false, errorText: PROBE_INVALID_TEXT };
  }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    // redirect "error": the probe must not be bounced to another host.
    response = await fetchFn(modelsUrl(settings), {
      method: "GET",
      redirect: "error",
      signal,
    });
  } catch (error: unknown) {
    if (signal.aborted) return { ok: false, errorText: PROBE_TIMEOUT_TEXT };
    console.error(PROBE_FAILED_LOG_LABEL, error);
    return { ok: false, errorText: await fetchFailureText(error, settings, permissions) };
  }
  if (!response.ok) {
    return { ok: false, errorText: "local model server returned an error" };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    // The body can stall past the timeout after the headers arrived: that is a timeout, not a bad answer.
    return {
      ok: false,
      errorText: signal.aborted
        ? PROBE_TIMEOUT_TEXT
        : "local model server sent an invalid response",
    };
  }
  const ids = modelIds(body);
  if (ids === null || ids.length === 0) {
    return { ok: false, errorText: PROBE_NO_MODEL_TEXT };
  }
  return { ok: true, model: ids[0] ?? "" };
}

/** True when the owner saved local model settings (the key is stored); the defaults that load without a save do not count. */
export async function hasSavedLocalModel(area: StorageArea): Promise<boolean> {
  const items = await area.get(LOCAL_MODEL_KEY);
  return items[LOCAL_MODEL_KEY] !== undefined;
}
