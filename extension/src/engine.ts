/**
 * Runs one relay call through its route: the tier chain the core sent with the lease. The order comes from
 * the saved engine order. A usable entry runs; a failure falls through to the next one. A cloud call is guarded
 * by the secret scan first.
 */

import type { AdapterOutcome } from "./cloudAdapters";
import type {
  RelayAttempt,
  RelayCall,
  RelayFailureReason,
  SecretGuard,
} from "./coreClientRelay";
import { saveAnsweredBy } from "./answeredBy";
import { loadCloudSetups } from "./cloudSetups";
import { runRoute, type RouteDeps } from "./engineRoute";
import { loadEngineOrder } from "./engineOrder";
import {
  loadModelFallback,
  saveLastEngine,
  saveModelFallback,
  type EngineMissing,
  type ModelFallback,
} from "./engineStatus";
import { loadLocalModelSettings } from "./localModel";
import type { HostPermissionsApi } from "./localModelPermission";
import type { NeutralRequest, NeutralResult } from "./neutral";
import type { ModelCache } from "./relayModel";
import type { StorageArea } from "./tokenStore";

/** attempts holds the chain entries that ran and failed, in order; absent on the engine's own budget timeout when no model was sent the call. */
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
  /** Runs one local entry under the local limit across relay lanes; absent means no limit. */
  localGate?: <T>(run: () => Promise<T>) => Promise<T>;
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
 * Runs one leased relay call through its route. The outcome keeps the attempts that failed,
 * so the relay can post them with the answer. A call without a route has an empty chain: it fails with no_engine.
 */
export async function runEngine(
  request: NeutralRequest,
  deps: EngineDeps,
  call: RelayCall,
): Promise<EngineOutcome> {
  // Read before the first await: the answer budget starts at the lease, not after the storage reads.
  const startedAt = deps.clock.now();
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
    ...(deps.localGate === undefined ? {} : { localGate: deps.localGate }),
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
  // The engine's own budget timeout carries the attempts of the models that were sent the call; when no
  // model was, it carries none.
  if (run.outcome.kind === "failure" && run.outcome.reason === "timeout" && run.attempts.length === 0)
    return run.outcome;
  return { ...run.outcome, attempts: run.attempts };
}
