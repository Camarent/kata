/**
 * Resolves the local model name for one call: the id the chosen model level names when the local server
 * lists it (matchModelId), otherwise the first id the server lists. The id list is read once per session
 * and cached, so one session never alternates between models.
 */

import { localModelUrl, matchModelId, modelIds, type LocalModelSettings } from "./localModel";
import type { ModelFallback } from "./engineStatus";

/**
 * The server's model ids, kept for the session, with the server URL they were read from.
 * Absent until one is read; a different server is a cache miss.
 */
export interface ModelCache {
  ids?: readonly string[];
  server?: string;
}

/** The model name to send, and the fallback when the chosen level was not listed (null when it was). */
export interface ResolvedModel {
  name: string;
  fallback: ModelFallback | null;
}

/** The ids from GET /v1/models, read once and cached; null when the answer is unusable or lists nothing. */
async function serverModelIds(
  settings: LocalModelSettings,
  fetchFn: typeof fetch,
  cache: ModelCache,
  timeoutMs: number,
): Promise<readonly string[] | null> {
  const server = localModelUrl(settings, "");
  if (cache.ids !== undefined && cache.server === server) return cache.ids;
  let answer: unknown;
  try {
    const res = await fetchFn(localModelUrl(settings, "/v1/models"), {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    answer = await res.json();
  } catch {
    return null;
  }
  const ids = modelIds(answer);
  if (ids === null || ids.length === 0) return null;
  cache.ids = ids;
  cache.server = server;
  return ids;
}

/**
 * The model name for the chosen level: the listed id it names, else the first listed id with a fallback.
 * Null when the server lists no model; the caller then treats the local engine as unusable.
 */
export async function resolveLocalModel(
  chosen: string,
  settings: LocalModelSettings,
  fetchFn: typeof fetch,
  cache: ModelCache,
  timeoutMs: number,
): Promise<ResolvedModel | null> {
  const ids = await serverModelIds(settings, fetchFn, cache, timeoutMs);
  if (ids === null) return null;
  const found = matchModelId(ids, chosen);
  if (found !== null) return { name: found, fallback: null };
  const first = ids[0];
  if (first === undefined) return null;
  return { name: first, fallback: { chosen, used: first } };
}
