import { REQUEST_TIMEOUT_MS } from "./config";
import { isLoopbackHost } from "./loopbackHost";
import type { StorageArea } from "./tokenStore";

export { isLoopbackHost };

/** Storage key holding the local model settings as one value. */
const LOCAL_MODEL_KEY = "kata.localModel";

/** Port of the default local model server (Ollama). */
const DEFAULT_PORT = 11434;

/** Local model server settings. host is always a loopback host; modelName is "" until one is picked. */
export interface LocalModelSettings {
  host: string;
  port: number;
  modelName: string;
}

/** Settings used when none are stored or the stored value is malformed. */
export const DEFAULT_LOCAL_MODEL_SETTINGS: LocalModelSettings = {
  host: "127.0.0.1",
  port: DEFAULT_PORT,
  modelName: "",
};

/** Result of probing the local model server. errorText is a fixed reason, never a URL or host. */
export type ProbeResult =
  { ok: true; model: string } | { ok: false; errorText: string };

/** Probe errorText when the server accepts no answer within REQUEST_TIMEOUT_MS. */
const PROBE_TIMEOUT_TEXT = "local model server did not answer in time";

/** Probe errorText when the request fails before any answer (nothing listens, or the connection drops). */
const PROBE_OFFLINE_TEXT = "local model server is offline";

/** True when port is an integer TCP port from 1 to 65535. */
function isValidPort(port: unknown): port is number {
  return (
    typeof port === "number" &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
  );
}

/** Throws when settings would send requests to a non-loopback host or to an invalid port. */
function assertSettings(settings: LocalModelSettings): void {
  if (!isLoopbackHost(settings.host)) {
    throw new Error(
      "local model host must be a loopback host (127.0.0.1, localhost or ::1)",
    );
  }
  if (!isValidPort(settings.port)) {
    throw new Error("local model port must be an integer from 1 to 65535");
  }
}

/** Returns the stored settings, or the defaults when none are stored or the value is unsafe or malformed. */
export async function loadLocalModelSettings(
  area: StorageArea,
): Promise<LocalModelSettings> {
  const items = await area.get(LOCAL_MODEL_KEY);
  const value: unknown = items[LOCAL_MODEL_KEY];
  if (typeof value !== "object" || value === null)
    return { ...DEFAULT_LOCAL_MODEL_SETTINGS };
  const v = value as Record<string, unknown>;
  const settings: LocalModelSettings = {
    host:
      typeof v.host === "string" ? v.host : DEFAULT_LOCAL_MODEL_SETTINGS.host,
    port: isValidPort(v.port) ? v.port : DEFAULT_PORT,
    modelName: typeof v.modelName === "string" ? v.modelName : "",
  };
  try {
    assertSettings(settings);
  } catch {
    return { ...DEFAULT_LOCAL_MODEL_SETTINGS };
  }
  return settings;
}

/** Validates and writes the settings, replacing any earlier ones. Throws on a non-loopback host or bad port. */
export async function saveLocalModelSettings(
  area: StorageArea,
  settings: LocalModelSettings,
): Promise<void> {
  assertSettings(settings);
  await area.set({
    [LOCAL_MODEL_KEY]: {
      host: settings.host,
      port: settings.port,
      modelName: settings.modelName,
    },
  });
}

/** Builds the URL of `path` on the local model server; IPv6 hosts get the brackets a URL needs. */
export function localModelUrl(settings: LocalModelSettings, path: string): string {
  const host = settings.host.includes(":")
    ? `[${settings.host.replace(/^\[|\]$/g, "")}]`
    : settings.host;
  return `http://${host}:${settings.port}${path}`;
}

/** Builds the GET /v1/models URL. */
function modelsUrl(settings: LocalModelSettings): string {
  return localModelUrl(settings, "/v1/models");
}

/** True when value has the OpenAI-style list shape: { data: [{ id: string }] }. */
function firstModelId(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("data" in value))
    return null;
  const data: unknown = value.data;
  if (!Array.isArray(data)) return null;
  const first: unknown = data[0];
  if (typeof first !== "object" || first === null || !("id" in first))
    return null;
  return typeof first.id === "string" && first.id !== "" ? first.id : null;
}

/**
 * Asks the loopback local model server for its model list. Refuses non-loopback hosts without a request.
 * Returns a fixed errorText on any failure, so no host or URL reaches the panel.
 */
export async function probeModel(
  settings: LocalModelSettings,
  fetchFn: typeof fetch,
): Promise<ProbeResult> {
  if (!isLoopbackHost(settings.host)) {
    return { ok: false, errorText: "local model host is not a loopback host" };
  }
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    // redirect "error": a loopback server must not bounce the probe to another host.
    response = await fetchFn(modelsUrl(settings), {
      method: "GET",
      redirect: "error",
      signal,
    });
  } catch {
    return {
      ok: false,
      errorText: signal.aborted ? PROBE_TIMEOUT_TEXT : PROBE_OFFLINE_TEXT,
    };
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
  const model = firstModelId(body);
  if (model === null) {
    return { ok: false, errorText: "local model server has no model loaded" };
  }
  return { ok: true, model };
}
