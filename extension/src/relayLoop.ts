/**
 * The add-on's relay loop: takes the model calls the core queued for the signed-in user, sends each
 * to its model (the local model server for relay.chat, Anthropic for relay.cloud) and posts the
 * answer or a failure reason back to the core.
 * The model address comes from the saved local model settings only, never from a core answer.
 * The cloud key is sent to Anthropic only, never posted to the core.
 */

import { LOCAL_MODEL_TIMEOUT_MS, REQUEST_TIMEOUT_MS, RELAY_MAX_ANSWER_BYTES } from "./config";
import { fillModel, type ModelCache } from "./relayModel";
import { askAnthropic, type CloudCallOutcome } from "./cloudCall";
import { loadCloudKey, type StoredCloudKey } from "./cloudKey";
import { CoreClient, CoreHttpError } from "./coreClient";
import { type RelayApi, type RelayCall, type RelayFailureReason, type RelayKind, relayApi } from "./coreClientRelay";
import type { CoreAuth } from "./backgroundBackend";
import { loadLocalModelSettings, localModelUrl, type LocalModelSettings } from "./localModel";
import { type HostPermissionsApi, hasHostPermission } from "./localModelPermission";
import type { StorageArea } from "./tokenStore";
import type { Session } from "./types";

/** Delay between two core polls while no call waits. */
// shortcut: polls the core every few seconds while signed in, so the service worker never sleeps; a chrome.alarms wake-up replaces it when idle cost shows.
export const RELAY_POLL_MS = 3000;

/** What one relay pass needs from the outside: the session, the call client, the saved settings, fetch and host permissions. */
export interface RelayDeps {
  /** The signed-in session, or null when signed out. */
  signedInSession(): Promise<Session | null>;
  relayFor(baseUrl: string): RelayApi;
  localModel(): Promise<LocalModelSettings>;
  /** The stored cloud key, or null when none is stored. */
  cloudKey(): Promise<StoredCloudKey | null>;
  fetchFn: typeof fetch;
  permissions: HostPermissionsApi;
  /** How long the local model may take to answer one chat call, in milliseconds. */
  localModelTimeoutMs: number;
  /** The model name the local server listed, read once per session. */
  modelCache: ModelCache;
}

/** Result of one pass: a call was answered, no call waited, the user is signed out, or the local model is off. */
export type RelayPass = "served" | "idle" | "signed-out" | "off";

/** Result of asking the local model: its raw answer text, or the reason it gave none. */
type ModelOutcome = { kind: "answer"; text: string } | { kind: "failed"; reason: RelayFailureReason };

/**
 * Reads the body up to `cap` UTF-8 bytes. Past the cap it cancels the stream and returns undefined,
 * so a runaway model never grows the worker's memory past the cap.
 */
async function readCapped(res: Response, cap: number): Promise<string | undefined> {
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel();
      return undefined;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * Sends the call body to the local model's chat endpoint, with the model name filled in when the core sent
 * none. A non-loopback saved host needs the browser's host permission first; without it, refused with no request.
 */
async function askModel(
  deps: Pick<RelayDeps, "fetchFn" | "permissions" | "localModelTimeoutMs" | "modelCache">,
  settings: LocalModelSettings,
  request: string,
): Promise<ModelOutcome> {
  if (!(await hasHostPermission(deps.permissions, settings))) return { kind: "failed", reason: "refused" };
  const body = await fillModel(request, settings, deps.fetchFn, deps.modelCache, deps.localModelTimeoutMs);
  const signal = AbortSignal.timeout(deps.localModelTimeoutMs);
  let res: Response;
  try {
    // redirect "error": a model server must not bounce the call to another host.
    res = await deps.fetchFn(localModelUrl(settings, "/v1/chat/completions"), {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body,
      signal,
    });
  } catch {
    // A model that does not answer in time is a timeout; a refused or dropped connection is model down.
    return { kind: "failed", reason: signal.aborted ? "timeout" : "model_error" };
  }
  // 400 and 404: the model server refused the request itself (bad body, unknown model), not a server fault.
  if (res.status === 400 || res.status === 404) return { kind: "failed", reason: "model_rejected" };
  if (!res.ok) return { kind: "failed", reason: "model_error" };
  let text: string | undefined;
  try {
    text = await readCapped(res, RELAY_MAX_ANSWER_BYTES);
  } catch {
    // The body can stall past the timeout after the headers arrived: that is a timeout, not a bad answer.
    return { kind: "failed", reason: signal.aborted ? "timeout" : "model_error" };
  }
  // Over the core cap: refused, the answer is never posted.
  return text === undefined ? { kind: "failed", reason: "refused" } : { kind: "answer", text };
}

/**
 * Sends a cloud call to Anthropic with the stored key. The request is the JSON body the core queued;
 * one that is not JSON is refused with no request.
 */
async function askCloud(
  deps: Pick<RelayDeps, "fetchFn">,
  stored: StoredCloudKey | null,
  request: string,
): Promise<ModelOutcome> {
  let body: unknown;
  try {
    body = JSON.parse(request);
  } catch {
    return { kind: "failed", reason: "refused" };
  }
  const outcome: CloudCallOutcome = await askAnthropic(deps.fetchFn, stored, body);
  return outcome.kind === "answer" ? { kind: "answer", text: outcome.body } : { kind: "failed", reason: outcome.reason };
}

/** Origin pattern of the stored cloud base URL for the host permission, or null when the URL does not parse. */
function cloudOriginPattern(baseUrl: string): string | null {
  try {
    return `${new URL(baseUrl).origin}/*`;
  } catch {
    return null;
  }
}

/** True when the stored key's origin has the browser's host permission granted. */
async function cloudGranted(deps: Pick<RelayDeps, "permissions">, stored: StoredCloudKey): Promise<boolean> {
  const pattern = cloudOriginPattern(stored.baseUrl);
  return pattern !== null && (await deps.permissions.contains({ origins: [pattern] }));
}

/**
 * The kinds this pass asks the core for: relay.chat when the local model is on; relay.cloud when a key
 * is stored and its origin is granted. Empty when neither applies.
 */
async function waitingKinds(
  deps: Pick<RelayDeps, "permissions">,
  settings: LocalModelSettings,
  stored: StoredCloudKey | null,
): Promise<RelayKind[]> {
  const kinds: RelayKind[] = [];
  if (settings.useLocalModel) kinds.push("relay.chat");
  if (stored !== null && (await cloudGranted(deps, stored))) kinds.push("relay.cloud");
  return kinds;
}

/**
 * Answers one leased call: the model's raw answer, or a failure reason when it gave none or the answer is too large.
 * A relay.cloud call goes to Anthropic with the stored key; a relay.chat call goes to the local model.
 */
async function answerCall(
  deps: RelayDeps,
  relay: RelayApi,
  call: RelayCall,
  settings: LocalModelSettings,
  stored: StoredCloudKey | null,
): Promise<void> {
  const outcome =
    call.kind === "relay.cloud"
      ? await askCloud(deps, stored, call.request)
      : await askModel(deps, settings, call.request);
  if (outcome.kind === "failed") {
    await relay.postFailure(call, outcome.reason);
    return;
  }
  try {
    await relay.postResult(call, outcome.text);
  } catch (err) {
    // The core answers 413 when the answer is over its cap: report that, not the answer.
    if (!(err instanceof CoreHttpError) || err.status !== 413) throw err;
    await relay.postFailure(call, "refused");
  }
}

/**
 * One relay pass: stops at sign-out with no core call; when no kind applies (local model off and no
 * granted cloud key), returns "off" with no core call either; otherwise takes and answers at most one call.
 */
export async function relayPass(deps: RelayDeps): Promise<RelayPass> {
  const session = await deps.signedInSession();
  if (session === null) return "signed-out";
  const settings = await deps.localModel();
  const stored = await deps.cloudKey();
  const kinds = await waitingKinds(deps, settings, stored);
  if (kinds.length === 0) return "off";
  const relay = deps.relayFor(session.baseUrl);
  const call = await relay.takeNext(kinds);
  if (call === null) return "idle";
  await answerCall(deps, relay, call, settings, stored);
  return "served";
}

/** A running relay loop: stop() ends it at its next pass; isRunning() is false once it has ended. */
export interface RelayLoop {
  stop(): void;
  isRunning(): boolean;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts the relay loop. It answers queued calls back to back, waits pollMs when none waits or the
 * local model is off (so turning it on starts polling without a restart), and ends at sign-out or
 * stop(). A failed pass goes to onError and is retried after pollMs.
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
      else if ((pass === "idle" || pass === "off") && running) await sleep(pollMs);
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
 * Starts the relay loop for the add-on's stored session. The OIDC bearer is the only credential;
 * the local model settings are read from storage on each call. The core auth is the one the
 * backend uses, so the popup and the relay share one OIDC refresh.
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
      localModel: () => loadLocalModelSettings(area),
      cloudKey: () => loadCloudKey(area),
      fetchFn: (input, init) => fetch(input, init),
      permissions,
      localModelTimeoutMs: LOCAL_MODEL_TIMEOUT_MS,
      modelCache: {},
    },
    RELAY_POLL_MS,
    (err) => console.error(err),
  );
}
