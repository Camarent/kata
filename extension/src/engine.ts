/**
 * Picks the engine for one relay call: local (the saved local model server) or cloud (the user's key).
 * The order comes from the saved engine order, then the job target. A usable engine runs; a failure
 * falls through to the other engine. A cloud call is guarded by the secret scan first.
 */

import { adaptersByKind, type AdapterOutcome } from "./cloudAdapters";
import { CLOUD_CALL_TIMEOUT_MS, LOCAL_MODEL_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from "./config";
import type { RelayFailureReason, SecretGuard } from "./coreClientRelay";
import { loadCloudKey, type StoredCloudKey } from "./cloudKey";
import { loadEngineOrder, type EngineOrder } from "./engineOrder";
import {
  loadModelFallback,
  saveLastEngine,
  saveModelFallback,
  type EngineMissing,
  type ModelFallback,
} from "./engineStatus";
import { localModelUrl, loadLocalModelSettings, probeModel, type LocalModelSettings } from "./localModel";
import type { HostPermissionsApi } from "./localModelPermission";
import { CLOUD_ONLY_LEVEL, modelForClass } from "./modelLevels";
import type { EngineName, NeutralRequest, NeutralResult } from "./neutral";
import { resolveLocalModel, type ModelCache } from "./relayModel";
import { scanSecrets } from "./secretScan";
import type { StorageArea } from "./tokenStore";

/** How long a local probe answer is reused before the server is probed again. */
const PROBE_CACHE_MS = 30000;

export type EngineOutcome =
  | { kind: "ok"; result: NeutralResult }
  | { kind: "failure"; reason: RelayFailureReason; missing?: EngineMissing; guard?: SecretGuard };

export interface EngineClock {
  now(): number;
}

/** Session cache: the last local probe answer and the first model the local server listed. */
export interface EngineCache {
  probe?: { server: string; usable: boolean; at: number };
  model: ModelCache;
}

/** Everything runEngine reaches outside itself. The caller builds each one; there is no default. */
export interface EngineDeps {
  fetch: typeof fetch;
  storage: StorageArea;
  permissions: Pick<HostPermissionsApi, "contains">;
  clock: EngineClock;
  cache: EngineCache;
}

type Attempt = { kind: "unusable"; missing: EngineMissing } | { kind: "ran"; outcome: EngineOutcome };

interface EngineContext {
  settings: LocalModelSettings;
  key: StoredCloudKey | null;
  deps: EngineDeps;
}

/** Engine try order: a saved override wins; otherwise the job target goes first. */
function enginesInOrder(order: EngineOrder, target: EngineName): readonly EngineName[] {
  if (order === "local") return ["local", "cloud"];
  if (order === "cloud") return ["cloud", "local"];
  return target === "local" ? ["local", "cloud"] : ["cloud", "local"];
}

function toOutcome(engine: EngineName, posted: AdapterOutcome): EngineOutcome {
  if (posted.kind === "failure") return { kind: "failure", reason: posted.reason };
  return { kind: "ok", result: { v: 2, engine, text: posted.text, usage: posted.usage } };
}

/** True when the local server's model list has an id. The answer is reused for PROBE_CACHE_MS. */
async function localUsable(settings: LocalModelSettings, deps: EngineDeps): Promise<boolean> {
  // The probe ignores the saved model name: the model is picked per task class in attemptLocal.
  const server = localModelUrl(settings, "");
  const now = deps.clock.now();
  const cached = deps.cache.probe;
  if (cached !== undefined && cached.server === server && now - cached.at < PROBE_CACHE_MS) {
    return cached.usable;
  }
  const probe = await probeModel({ ...settings, modelName: "" }, deps.fetch);
  deps.cache.probe = { server, usable: probe.ok, at: now };
  return probe.ok;
}

/** Stores the fallback for the panel; writes only when the stored value differs. */
async function recordModelFallback(area: StorageArea, fallback: ModelFallback | null): Promise<void> {
  const stored = await loadModelFallback(area);
  if (stored?.chosen === fallback?.chosen && stored?.used === fallback?.used) return;
  await saveModelFallback(area, fallback);
}

async function attemptLocal(request: NeutralRequest, ctx: EngineContext): Promise<Attempt> {
  const level = modelForClass(ctx.settings.models, request.task_class);
  if (level === CLOUD_ONLY_LEVEL) return { kind: "unusable", missing: "local" };
  if (!(await localUsable(ctx.settings, ctx.deps))) return { kind: "unusable", missing: "local" };
  const resolved = await resolveLocalModel(level, ctx.settings, ctx.deps.fetch, ctx.deps.cache.model, REQUEST_TIMEOUT_MS);
  if (resolved === null) return { kind: "unusable", missing: "local" };
  const posted = await adaptersByKind.openai.call(
    request,
    { baseUrl: localModelUrl(ctx.settings, "/v1"), model: resolved.name, key: "" },
    ctx.deps.fetch,
    AbortSignal.timeout(LOCAL_MODEL_TIMEOUT_MS),
  );
  // Written only for an answer: a failed call writes nothing (see runEngine).
  if (posted.kind === "ok") await recordModelFallback(ctx.deps.storage, resolved.fallback);
  return { kind: "ran", outcome: toOutcome("local", posted) };
}

/** Origin pattern of a cloud base URL for the host permission; null when the URL does not parse. */
function cloudOriginPattern(baseUrl: string): string | null {
  try {
    return `${new URL(baseUrl).origin}/*`;
  } catch {
    return null;
  }
}

/** The first secret finding in the system text, else in the user text; null when neither has one. */
function guardBlocks(request: NeutralRequest): SecretGuard | null {
  const inSystem = scanSecrets(request.system)[0];
  if (inSystem !== undefined) return { rule: inSystem.rule, foundIn: "system" };
  const inUser = scanSecrets(request.user)[0];
  if (inUser !== undefined) return { rule: inUser.rule, foundIn: "user" };
  return null;
}

async function attemptCloud(request: NeutralRequest, ctx: EngineContext): Promise<Attempt> {
  const key = ctx.key;
  if (key === null) return { kind: "unusable", missing: "cloud" };
  const pattern = cloudOriginPattern(key.baseUrl);
  // The host permission is checked before every call, not cached.
  const granted = pattern !== null && (await ctx.deps.permissions.contains({ origins: [pattern] }));
  if (!granted) return { kind: "unusable", missing: "permission" };
  const guard = guardBlocks(request);
  if (guard !== null) return { kind: "ran", outcome: { kind: "failure", reason: "secret_blocked", guard } };
  const posted = await adaptersByKind[key.kind].call(
    request,
    { baseUrl: key.baseUrl, model: key.model, key: key.apiKey },
    ctx.deps.fetch,
    AbortSignal.timeout(CLOUD_CALL_TIMEOUT_MS),
  );
  return { kind: "ran", outcome: toOutcome("cloud", posted) };
}

/**
 * Runs one relay call on the first usable engine in order. A failure of a usable engine falls through
 * to the next one; secret_blocked returns at once. Nothing is written to storage on a failure.
 */
export async function runEngine(
  target: EngineName,
  request: NeutralRequest,
  deps: EngineDeps,
): Promise<EngineOutcome> {
  const order = await loadEngineOrder(deps.storage);
  const ctx: EngineContext = {
    settings: await loadLocalModelSettings(deps.storage),
    key: await loadCloudKey(deps.storage),
    deps,
  };
  let lastFailure: EngineOutcome | null = null;
  let cloudMissing: EngineMissing | null = null;
  for (const engine of enginesInOrder(order, target)) {
    const attempt = engine === "local" ? await attemptLocal(request, ctx) : await attemptCloud(request, ctx);
    if (attempt.kind === "unusable") {
      if (engine === "cloud") cloudMissing = attempt.missing;
      continue;
    }
    if (attempt.outcome.kind === "ok") {
      await saveLastEngine(deps.storage, { engine: attempt.outcome.result.engine, at: deps.clock.now() });
      return attempt.outcome;
    }
    if (attempt.outcome.reason === "secret_blocked") return attempt.outcome;
    lastFailure = attempt.outcome;
  }
  if (lastFailure !== null) return lastFailure;
  // Local is always unusable here. A cloud key that is saved but not granted is the fix the user can make.
  return { kind: "failure", reason: "no_engine", missing: cloudMissing === "permission" ? "permission" : "both" };
}
