/**
 * The add-on's relay loop: takes the model calls the core queued for the signed-in user and answers
 * each one through the engine chooser (the local model or the cloud key), then posts the neutral
 * result or a failure reason back to the core.
 * The core never receives a cloud key or a model address.
 */

import { REQUEST_TIMEOUT_MS } from "./config";
import { type EngineDeps, type EngineOutcome, runEngine } from "./engine";
import { saveEngineMissing } from "./engineStatus";
import { CoreClient, CoreHttpError } from "./coreClient";
import { type RelayApi, type RelayCall, relayApi } from "./coreClientRelay";
import type { CoreAuth } from "./backgroundBackend";
import type { EngineName } from "./neutral";
import type { HostPermissionsApi } from "./localModelPermission";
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
export type RelayPass = "served" | "idle" | "signed-out";

/**
 * Answers one leased call through the engine chooser: a failure goes to the core as its reason;
 * a result that is over the core cap is refused, the answer is never posted.
 * The missing note of the call is saved for the status line before the answer goes out.
 */
async function answerCall(deps: RelayDeps, relay: RelayApi, call: RelayCall): Promise<void> {
  const outcome: EngineOutcome = await runEngine(call.target, call.request, deps.engine);
  await saveEngineMissing(deps.engine.storage, outcome.kind === "failure" ? (outcome.missing ?? null) : null);
  if (outcome.kind === "failure") {
    await relay.postFailure(call, outcome.reason, outcome.guard);
    return;
  }
  try {
    await relay.postResult(call, outcome.result);
  } catch (err) {
    if (!(err instanceof CoreHttpError)) throw err;
    // The core answers 413 when the answer is over its cap: report that, not the answer.
    if (err.status === 413) {
      await relay.postFailure(call, "refused");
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
 * aimed at either engine.
 */
export async function relayPass(deps: RelayDeps): Promise<RelayPass> {
  const session = await deps.signedInSession();
  if (session === null) return "signed-out";
  const relay = deps.relayFor(session.baseUrl);
  const call = await relay.takeNext(RELAY_TARGETS);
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
 * Starts the relay loop. It answers queued calls back to back, waits pollMs when none waits, and
 * ends at sign-out or stop(). A failed pass goes to onError and is retried after pollMs.
 */
export function startRelayLoop(deps: RelayDeps, pollMs: number, onError: (err: unknown) => void): RelayLoop {
  let running = true;
  const run = async (): Promise<void> => {
    while (running) {
      let pass: RelayPass = "idle";
      try {
        pass = await relayPass(deps);
      } catch (err) {
        onError(err);
      }
      if (pass === "signed-out") running = false;
      else if (pass === "idle" && running) await sleep(pollMs);
    }
  };
  void run();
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
  );
}
