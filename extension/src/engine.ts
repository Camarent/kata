/**
 * Picks the engine for one relay call: local (the saved local model server) or cloud (the user's key).
 * The order comes from the saved engine order, then the job target. A usable engine runs; a failure
 * falls through to the other engine. A cloud call is guarded by the secret scan first.
 */

import { adaptersByKind, type AdapterOutcome } from "./cloudAdapters";
import {
  CLOUD_CALL_TIMEOUT_MS,
  LOCAL_MODEL_TIMEOUT_MS,
  RELAY_ANSWER_BUDGET_MS,
  REQUEST_TIMEOUT_MS,
} from "./config";
import type {
  RelayAttempt,
  RelayCall,
  RelayFailureReason,
  SecretGuard,
} from "./coreClientRelay";
import { loadCloudKey, type StoredCloudKey } from "./cloudKey";
import { cloudOriginPattern, guardBlocks, relayReasonOf } from "./cloudLevel";
import { saveAnsweredBy } from "./answeredBy";
import { loadCloudSetups } from "./cloudSetups";
import { runRoute, type RouteDeps } from "./engineRoute";
import { loadEngineOrder, type EngineOrder } from "./engineOrder";
import {
  loadModelFallback,
  saveLastEngine,
  saveModelFallback,
  type EngineMissing,
  type ModelFallback,
} from "./engineStatus";
import {
  localModelUrl,
  loadLocalModelSettings,
  probeModel,
  type LocalModelSettings,
} from "./localModel";
import {
  hasHostPermission,
  type HostPermissionsApi,
} from "./localModelPermission";
import { CLOUD_ONLY_LEVEL, modelForClass } from "./modelLevels";
import type { EngineName, NeutralRequest, NeutralResult } from "./neutral";
import { resolveLocalModel, type ModelCache } from "./relayModel";
import type { StorageArea } from "./tokenStore";

/** How long a local probe answer is reused before the server is probed again. */
const PROBE_CACHE_MS = 30000;

/** attempts is set only on a routed call: the chain entries that ran and failed, in order. */
export type EngineOutcome =
  | { kind: "ok"; result: NeutralResult; attempts?: readonly RelayAttempt[] }
  | {
      kind: "failure";
      reason: RelayFailureReason;
      missing?: EngineMissing;
      guard?: SecretGuard;
      attempts?: readonly RelayAttempt[];
    };

export interface EngineClock {
  now(): number;
}

/** Session cache: the last usable local probe and the first model the local server listed. A failed probe is not cached. */
export interface EngineCache {
  probe?: { server: string; at: number };
  model: ModelCache;
}

/** Everything runEngine reaches outside itself. The caller builds each one; there is no default. */
export interface EngineDeps {
  fetch: typeof fetch;
  storage: StorageArea;
  permissions: Pick<HostPermissionsApi, "contains">;
  clock: EngineClock;
  cache: EngineCache;
  /** Runs one cloud call at a time across relay lanes; absent means no limit. */
  cloudGate?: <T>(run: () => Promise<T>) => Promise<T>;
}

type Attempt =
  | { kind: "unusable"; missing: EngineMissing }
  | { kind: "ran"; outcome: EngineOutcome };

interface EngineContext {
  settings: LocalModelSettings;
  key: StoredCloudKey | null;
  deps: EngineDeps;
  /** Clock reading when the relay call was leased; the answer budget counts from it. */
  startedAt: number;
}

/** Engine try order: a saved override wins; otherwise the job target goes first. */
function enginesInOrder(
  order: EngineOrder,
  target: EngineName,
): readonly EngineName[] {
  if (order === "local") return ["local", "cloud"];
  if (order === "cloud") return ["cloud", "local"];
  return target === "local" ? ["local", "cloud"] : ["cloud", "local"];
}

function toOutcome(engine: EngineName, posted: AdapterOutcome): EngineOutcome {
  if (posted.kind === "failure")
    return { kind: "failure", reason: posted.reason };
  return {
    kind: "ok",
    result: { v: 2, engine, text: posted.text, usage: posted.usage },
  };
}

/**
 * True when the local server's model list has an id. A usable answer is reused for PROBE_CACHE_MS;
 * a failed one is probed again on the next call.
 */
async function localUsable(
  settings: LocalModelSettings,
  deps: EngineDeps,
): Promise<boolean> {
  // The probe ignores the saved model name: the model is picked per task class in attemptLocal.
  const server = localModelUrl(settings, "");
  const now = deps.clock.now();
  const cached = deps.cache.probe;
  if (
    cached !== undefined &&
    cached.server === server &&
    now - cached.at < PROBE_CACHE_MS
  )
    return true;
  const probe = await probeModel(settings, deps.fetch, deps.permissions);
  if (!probe.ok) return false;
  deps.cache.probe = { server, at: now };
  return true;
}

/** Stores the fallback for the panel; writes only when the stored value differs. */
async function recordModelFallback(
  area: StorageArea,
  fallback: ModelFallback | null,
): Promise<void> {
  const stored = await loadModelFallback(area);
  if (stored?.chosen === fallback?.chosen && stored?.used === fallback?.used)
    return;
  await saveModelFallback(area, fallback);
}

/**
 * One chat call to the local server, through the OpenAI-style adapter with no key. Checked at each send, so probe
 * time counts: with no answer budget left it sends nothing and fails as a timeout; otherwise the timeout is the
 * smaller of LOCAL_MODEL_TIMEOUT_MS and the budget left.
 */
function sendLocal(
  request: NeutralRequest,
  ctx: EngineContext,
  model: string,
): Promise<AdapterOutcome> {
  const left = ctx.startedAt + RELAY_ANSWER_BUDGET_MS - ctx.deps.clock.now();
  if (left <= 0) return Promise.resolve({ kind: "failure", reason: "timeout" });
  return adaptersByKind.openai.call(
    request,
    { baseUrl: localModelUrl(ctx.settings, "/v1"), model, key: "" },
    ctx.deps.fetch,
    AbortSignal.timeout(Math.min(LOCAL_MODEL_TIMEOUT_MS, left)),
  );
}

async function attemptLocal(
  request: NeutralRequest,
  ctx: EngineContext,
): Promise<Attempt> {
  // The local model takes text only: an image request skips it and goes to the cloud engine, or fails with "images".
  if (request.images.length > 0) return { kind: "unusable", missing: "images" };
  const level = modelForClass(ctx.settings.models, request.task_class);
  if (level === CLOUD_ONLY_LEVEL) return { kind: "unusable", missing: "local" };
  // Checked before the probe: a host the browser has not granted is never fetched.
  if (!(await hasHostPermission(ctx.deps.permissions, ctx.settings))) {
    return { kind: "unusable", missing: "local_permission" };
  }
  if (!(await localUsable(ctx.settings, ctx.deps)))
    return { kind: "unusable", missing: "local" };
  const resolved = await resolveLocalModel(
    level,
    ctx.settings,
    ctx.deps.fetch,
    ctx.deps.cache.model,
    REQUEST_TIMEOUT_MS,
  );
  if (resolved === null) return { kind: "unusable", missing: "local" };
  let posted = await sendLocal(request, ctx, resolved.name);
  if (posted.kind === "failure" && posted.connectionDropped === true) {
    // The connection was refused or dropped: probe again, then send the same call once more. A second drop is unusable.
    delete ctx.deps.cache.probe;
    if (!(await localUsable(ctx.settings, ctx.deps)))
      return { kind: "unusable", missing: "local" };
    posted = await sendLocal(request, ctx, resolved.name);
    if (posted.kind === "failure" && posted.connectionDropped === true)
      return { kind: "unusable", missing: "local" };
  }
  // Written only for an answer: a failed call writes nothing (see runEngine).
  if (posted.kind === "ok")
    await recordModelFallback(ctx.deps.storage, resolved.fallback);
  return { kind: "ran", outcome: toOutcome("local", posted) };
}

async function attemptCloud(
  request: NeutralRequest,
  ctx: EngineContext,
): Promise<Attempt> {
  const key = ctx.key;
  if (key === null) return { kind: "unusable", missing: "cloud" };
  const pattern = cloudOriginPattern(key.baseUrl);
  // The host permission is checked before every call, not cached.
  const granted =
    pattern !== null &&
    (await ctx.deps.permissions.contains({ origins: [pattern] }));
  if (!granted) return { kind: "unusable", missing: "permission" };
  const guard = guardBlocks(request);
  if (guard !== null)
    return {
      kind: "ran",
      outcome: { kind: "failure", reason: "secret_blocked", guard },
    };
  // Checked when the gate hands over the turn, not earlier: a call that waited for the cloud lane may no longer fit the budget.
  // Checked when the gate hands over the turn, not earlier: a call that waited for the cloud lane may no longer fit the budget.
  // False when the budget ran out before the send: that timeout is the engine's own, not a cloud answer.
  let sent = false;
  const send = (): ReturnType<
    (typeof adaptersByKind)[typeof key.kind]["call"]
  > => {
    const elapsed = ctx.deps.clock.now() - ctx.startedAt;
    if (elapsed + CLOUD_CALL_TIMEOUT_MS > RELAY_ANSWER_BUDGET_MS) {
      return Promise.resolve({ kind: "failure", reason: "timeout" });
    }
    sent = true;
    return adaptersByKind[key.kind].call(
      request,
      { baseUrl: key.baseUrl, model: key.model, key: key.apiKey },
      ctx.deps.fetch,
      AbortSignal.timeout(CLOUD_CALL_TIMEOUT_MS),
    );
  };
  const posted = await (ctx.deps.cloudGate ? ctx.deps.cloudGate(send) : send());
  if (posted.kind === "failure")
    return {
      kind: "ran",
      outcome: {
        kind: "failure",
        reason: sent ? relayReasonOf(posted) : posted.reason,
      },
    };
  return { kind: "ran", outcome: toOutcome("cloud", posted) };
}

/**
 * Runs a leased call that carries a route through its add-on chain (runRoute). The outcome keeps the
 * attempts that failed, so the relay can post them with the answer.
 */
async function runRouted(
  call: RelayCall,
  request: NeutralRequest,
  deps: EngineDeps,
  startedAt: number,
): Promise<EngineOutcome> {
  const routeDeps: RouteDeps = {
    fetch: deps.fetch,
    permissions: deps.permissions,
    clock: deps.clock,
    cache: deps.cache,
    settings: await loadLocalModelSettings(deps.storage),
    setups: await loadCloudSetups(deps.storage),
    startedAt,
    order: await loadEngineOrder(deps.storage),
    ...(deps.cloudGate === undefined ? {} : { cloudGate: deps.cloudGate }),
  };
  const run = await runRoute(call, request, routeDeps);
  // The answered-by record of the level is written only when a setup of the level was tried.
  if (run.answer !== null && call.route !== undefined)
    await saveAnsweredBy(deps.storage, call.route.level, run.answer);
  if (run.outcome.kind === "ok") {
    // The model fallback is written for a local answer only; a failed call writes neither it nor lastEngine.
    if (run.outcome.result.engine === "local")
      await recordModelFallback(deps.storage, run.fallback);
    await saveLastEngine(deps.storage, {
      engine: run.outcome.result.engine,
      at: deps.clock.now(),
    });
  }
  return { ...run.outcome, attempts: run.attempts };
}

/**
 * Runs one relay call on the first usable engine in order. A failure of a usable engine falls through
 * to the next one; secret_blocked returns at once. Nothing is written to storage on a failure.
 * A call with a route (the 4th argument) runs the route instead; the legacy order is then not read.
 */
export async function runEngine(
  target: EngineName,
  request: NeutralRequest,
  deps: EngineDeps,
  call?: RelayCall,
): Promise<EngineOutcome> {
  // Read before the first await: the answer budget starts at the lease, not after the storage reads.
  const startedAt = deps.clock.now();
  if (call?.route !== undefined)
    return runRouted(call, request, deps, startedAt);
  const order = await loadEngineOrder(deps.storage);
  const ctx: EngineContext = {
    settings: await loadLocalModelSettings(deps.storage),
    key: await loadCloudKey(deps.storage),
    deps,
    startedAt,
  };
  let lastFailure: EngineOutcome | null = null;
  let localMissing: EngineMissing | null = null;
  let cloudMissing: EngineMissing | null = null;
  for (const engine of enginesInOrder(order, target)) {
    const attempt =
      engine === "local"
        ? await attemptLocal(request, ctx)
        : await attemptCloud(request, ctx);
    if (attempt.kind === "unusable") {
      if (engine === "cloud") cloudMissing = attempt.missing;
      else localMissing = attempt.missing;
      continue;
    }
    if (attempt.outcome.kind === "ok") {
      await saveLastEngine(deps.storage, {
        engine: attempt.outcome.result.engine,
        at: deps.clock.now(),
      });
      return attempt.outcome;
    }
    if (attempt.outcome.reason === "secret_blocked") return attempt.outcome;
    lastFailure = attempt.outcome;
  }
  if (lastFailure !== null) return lastFailure;
  // A local host not granted is named first: the user grants it in Settings. Then a cloud host not granted.
  if (localMissing === "local_permission")
    return {
      kind: "failure",
      reason: "no_engine",
      missing: "local_permission",
    };
  // An image request skipped the local engine: with no cloud key the reason is the images, not the local model.
  if (localMissing === "images" && cloudMissing !== "permission") {
    return { kind: "failure", reason: "no_engine", missing: "images" };
  }
  if (cloudMissing === "permission") {
    return {
      kind: "failure",
      reason: "permission_missing",
      missing: "permission",
    };
  }
  return { kind: "failure", reason: "no_engine", missing: "both" };
}
