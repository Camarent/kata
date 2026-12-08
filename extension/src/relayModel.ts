/**
 * Fills the model name of a relayed chat request when the core sent none. The saved local model name
 * wins; otherwise the first model the local server lists is used, read once per session and cached.
 * Every failure returns the request unchanged, so the model server answers its own error.
 */

import { localModelUrl, type LocalModelSettings } from "./localModel";

/**
 * The first model the local server listed, kept for the session, with the server URL it was read from.
 * Absent until one is read; a different server is a cache miss.
 */
export interface ModelCache {
  model?: string;
  server?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Name of the first entry of the GET /api/tags answer { models: [{ name }] }, or null when there is none. */
function firstModelName(value: unknown): string | null {
  if (!isRecord(value) || !Array.isArray(value.models)) return null;
  const first: unknown = value.models[0];
  if (!isRecord(first) || typeof first.name !== "string" || first.name === "")
    return null;
  return first.name;
}

/** The server's first model name, read once and cached; null when the answer is unusable. */
async function serverModelName(
  settings: LocalModelSettings,
  fetchFn: typeof fetch,
  cache: ModelCache,
  timeoutMs: number,
): Promise<string | null> {
  const server = localModelUrl(settings, "");
  if (cache.model !== undefined && cache.server === server) return cache.model;
  let answer: unknown;
  try {
    const res = await fetchFn(localModelUrl(settings, "/api/tags"), {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    answer = await res.json();
  } catch {
    return null;
  }
  const name = firstModelName(answer);
  if (name !== null) {
    cache.model = name;
    cache.server = server;
  }
  return name;
}

/**
 * Returns the request text with a model name set. A request that already names a model, or that is not
 * a JSON object, comes back unchanged with no fetch. Otherwise the saved settings name is used, then the
 * server list (through `cache`), with the tags request given `timeoutMs` milliseconds to answer.
 */
export async function fillModel(
  body: string,
  settings: LocalModelSettings,
  fetchFn: typeof fetch,
  cache: ModelCache,
  timeoutMs: number,
): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  if (!isRecord(parsed) || Array.isArray(parsed)) return body;
  if (typeof parsed.model === "string" && parsed.model !== "") return body;
  const name =
    settings.modelName !== ""
      ? settings.modelName
      : await serverModelName(settings, fetchFn, cache, timeoutMs);
  if (name === null) return body;
  return JSON.stringify({ ...parsed, model: name });
}
