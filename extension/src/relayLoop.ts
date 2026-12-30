/**
 * The add-on's relay loop: takes the model calls the core queued for the signed-in user and answers
 * each one through the engine chooser (the local model or the cloud key), then posts the neutral
 * result or a failure reason back to the core.
 * The core never receives a cloud key or a model address.
 */

import { CLOUD_CALL_CONCURRENCY, LOCAL_CALL_CONCURRENCY_DEFAULT, REQUEST_TIMEOUT_MS } from "./config";
import { type EngineDeps, type EngineOutcome, runEngine } from "./engine";
import { type EngineOrder, loadEngineOrder } from "./engineOrder";
import { dropOldCloudKey } from "./cloudSetups";
import { saveEngineMissing } from "./engineStatus";
import { CoreClient, CoreHttpError } from "./coreClient";
import { type RelayApi, type RelayCall, relayApi } from "./coreClientRelay";
import type { CoreAuth } from "./backgroundBackend";
import type { EngineName } from "./neutral";
import type { HostPermissionsApi } from "./localModelPermission";
import { SettingsStore } from "./settingsStore";
import type { StorageArea } from "./tokenStore";
import type { Session } from "./types";

/** Delay between two core polls while no call waits. */
// shortcut: polls the core every few seconds while signed in; timers do not keep the service worker awake, so the relay alarm restarts the loop after a suspension. Upgrade: a chrome.alarms-only wake-up when idle cost shows.
export const RELAY_POLL_MS = 3000;

/** The targets every pass asks the core for: the add-on always asks both, and the engine chooser decides. */
const RELAY_TARGETS: readonly EngineName[] = ["local", "cloud"];

/** What one relay pass needs from the outside: the session, the call client and the engine's dependencies. */
export interface RelayDeps {
  /** The signed-in session, or null when signed out. */
  signedInSession(): Promise<Session | null>;
  relayFor(baseUrl: string): RelayApi;
  /** What runEngine reaches outside the relay: fetch, storage, permissions, clock and the session cache. */
  engine: EngineDeps;
}

/** Result of one pass: a call was answered, no call waited, or the user is signed out. */
type RelayPass = "served" | "idle" | "signed-out";

/**
 * Answers one leased call through the engine chooser: a failure goes to the core as its reason;
 * a result that is over the core cap is refused, the answer is never posted.
 * The missing note of the call is saved for the status line before the answer goes out.
 */
async function answerCall(deps: RelayDeps, relay: RelayApi, call: RelayCall): Promise<void> {
  const outcome: EngineOutcome = await runEngine(call.request, deps.engine, call);
  await saveEngineMissing(deps.engine.storage, outcome.kind === "failure" ? (outcome.missing ?? null) : null);
  if (outcome.kind === "failure") {
    await relay.postFailure(call, outcome.reason, outcome.guard, outcome.attempts);
    return;
  }
  try {
    await relay.postResult(call, outcome.result, outcome.attempts);
  } catch (err) {
    if (!(err instanceof CoreHttpError)) throw err;
    // The core answers 413 when the answer is over its cap: report that, not the answer.
    if (err.status === 413) {
      await relay.postFailure(call, "refused", undefined, outcome.attempts);
      return;
    }
    // Any other 4xx except 409 (lease conflict, rethrown) means the core rejected the result: fail the call.
    if (err.status >= 400 && err.status < 500 && err.status !== 409) {
      await relay.postFailure(call, "model_error");
      return;
    }
    throw err;
  }
}

/**
 * One relay pass: stops at sign-out with no core call; otherwise takes and answers at most one call
 * aimed at one of the targets (both engines by default).
 */
export async function relayPass(deps: RelayDeps, targets: readonly EngineName[] = RELAY_TARGETS): Promise<RelayPass> {
  const session = await deps.signedInSession();
  if (session === null) return "signed-out";
  const relay = deps.relayFor(session.baseUrl);
  const call = await relay.takeNext(targets);
  if (call === null) return "idle";
  await answerCall(deps, relay, call);
  return "served";
}

/** A running relay loop: stop() ends it at its next pass; isRunning() is false once it has ended. */
export interface RelayLoop {
  stop(): void;
  isRunning(): boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A gate that runs at most `slots` calls at once across all lanes; the rest wait in order.
 * The freed slot goes straight to the oldest waiter, so its count stays taken.
 */
function gateOf(slots: number): <T>(run: () => Promise<T>) => Promise<T> {
  let free = slots;
  const waiting: Array<() => void> = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next === undefined) free += 1;
      else next();
    }
  };
}

/**
 * Starts the relay loop. It answers queued calls, waits pollMs when none waits, and ends at sign-out
 * or stop(). A failed pass goes to onError and is retried after pollMs; a failed pass never stops
 * the other lanes. Cloud calls run CLOUD_CALL_CONCURRENCY at a time over all lanes. localConcurrency()
 * is the number of local lanes; in the cloud order, where the lanes serve both targets, it limits the
 * local model runs of all calls instead. The count is read once at start (the setting is clamped by the
 * settings store).
 */
export function startRelayLoop(
  deps: RelayDeps,
  pollMs: number,
  onError: (err: unknown) => void,
  localConcurrency: () => Promise<number>,
): RelayLoop {
  let running = true;
  // One gate over the cloud across all lanes: at most CLOUD_CALL_CONCURRENCY cloud calls run at once, the rest wait in order.
  // A local-target call that falls through to the cloud takes a slot here too.
  const cloudGate = gateOf(CLOUD_CALL_CONCURRENCY);
  const gated: RelayDeps = { ...deps, engine: { ...deps.engine, cloudGate } };
  // The local limit is read once. A failed read falls back to the default, so one bad read never stops the lanes.
  // Cloud lanes start without waiting for the read; a local run waits for it inside localGate.
  const localSlots = localConcurrency().catch(() => LOCAL_CALL_CONCURRENCY_DEFAULT);
  // One gate over the local model across all lanes: at most localConcurrency() local runs at once, the rest wait in order.
  const localGateOf = localSlots.then((slots) => gateOf(slots));
  const localGate = async <T>(run: () => Promise<T>): Promise<T> => (await localGateOf)(run);
  const lane = async (laneDeps: RelayDeps, targets: readonly EngineName[]): Promise<void> => {
    while (running) {
      let pass: RelayPass = "idle";
      try {
        pass = await relayPass(laneDeps, targets);
      } catch (err) {
        onError(err);
      }
      if (pass === "signed-out") running = false;
      else if (pass === "idle" && running) await sleep(pollMs);
    }
  };
  // shortcut: each lane polls the core on its own while idle, so an idle lane costs one poll per pollMs; share one poll across lanes when that poll load shows.
  const startLanes = (count: number, laneDeps: RelayDeps, targets: readonly EngineName[]): void => {
    for (let slot = 0; slot < count; slot += 1) void lane(laneDeps, targets);
  };
  const start = async (): Promise<void> => {
    // A saved "cloud" order answers every call from the cloud first: lanes over both targets, the cloud gate caps the cloud calls.
    // A failed read falls back to "auto": the cloud lanes still start.
    const order = await loadEngineOrder(deps.engine.storage).catch((): EngineOrder => "auto");
    if (order === "cloud") {
      startLanes(CLOUD_CALL_CONCURRENCY, { ...gated, engine: { ...gated.engine, localGate } }, RELAY_TARGETS);
      return;
    }
    startLanes(CLOUD_CALL_CONCURRENCY, gated, ["cloud"]);
    startLanes(await localSlots, gated, ["local"]);
  };
  start().catch(onError);
  return {
    stop: () => {
      running = false;
    },
    isRunning: () => running,
  };
}

/**
 * Starts the relay loop for the add-on's stored session. The OIDC bearer is the only credential
 * sent to the core; the engine reads its settings and cloud key from storage on each call. The core
 * auth is the one the backend uses, so the popup and the relay share one OIDC refresh.
 */
export function startLocalRelay(
  area: StorageArea,
  core: Pick<CoreAuth, "tokens" | "auth">,
  permissions: HostPermissionsApi,
): RelayLoop {
  const { tokens, auth } = core;
  // The old single cloud key is dropped at start. A failed clear is logged without the value and never stops the loop.
  void dropOldCloudKey(area).catch(() => console.error("could not clear the old cloud key"));
  return startRelayLoop(
    {
      signedInSession: async () => {
        const session = await tokens.loadSession();
        if (session === null) return null;
        return (await tokens.loadOidcTokens()) === null ? null : session;
      },
      relayFor: (baseUrl) => relayApi(new CoreClient({ baseUrl, auth, timeoutMs: REQUEST_TIMEOUT_MS })),
      engine: {
        fetch: (input, init) => fetch(input, init),
        storage: area,
        permissions,
        clock: { now: () => Date.now() },
        cache: { model: {} },
      },
    },
    RELAY_POLL_MS,
    (err) => console.error(err),
    () => new SettingsStore(area).localConcurrency(),
  );
}
