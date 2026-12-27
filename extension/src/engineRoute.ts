/**
 * Runs one leased call down its add-on chain: the tier entries the core sent, in order, from the first
 * entry whose engine is the call target. Each entry gets an abort timeout of its deadline or the answer
 * budget left, whichever is smaller. A usable entry that fails hands over to the next one; secret_blocked
 * returns at once.
 */

import { adaptersByKind, type AdapterOutcome } from "./cloudAdapters";
import type { StoredCloudKey } from "./cloudKey";
import { RELAY_ANSWER_BUDGET_MS, REQUEST_TIMEOUT_MS } from "./config";
import type { EngineCache, EngineClock } from "./engine";
import type {
  RelayAttempt,
  RelayCall,
  RelayFailureReason,
  SecretGuard,
} from "./coreClientRelay";
import type { Schemas } from "./generated/coreApi";
import {
  localModelUrl,
  probeModel,
  type LocalModelSettings,
} from "./localModel";
import {
  hasHostPermission,
  type HostPermissionsApi,
} from "./localModelPermission";
import type { NeutralRequest, NeutralResult } from "./neutral";
import { resolveLocalModel } from "./relayModel";
import { scanSecrets } from "./secretScan";

/** How long a local probe answer is reused before the server is probed again. */
const PROBE_CACHE_MS = 30000;
/** HTTP status a local server answers when it is busy. */
const LOCAL_BUSY_STATUS = 503;

type RouteEntry = Schemas["RouteEntry"];
type AdapterFailure = Extract<AdapterOutcome, { kind: "failure" }>;

type RouteOutcome =
  | { kind: "ok"; result: NeutralResult }
  | { kind: "failure"; reason: RelayFailureReason; guard?: SecretGuard };

interface RouteRun {
  outcome: RouteOutcome;
  /** One entry per entry that ran and failed, in chain order. */
  attempts: RelayAttempt[];
}

/** Everything runRoute reaches outside itself. The caller builds each one; there is no default. */
export interface RouteDeps {
  fetch: typeof fetch;
  permissions: Pick<HostPermissionsApi, "contains">;
  clock: EngineClock;
  cache: EngineCache;
  settings: LocalModelSettings;
  /** The user's cloud key; null when none is stored. */
  key: StoredCloudKey | null;
  /** Clock reading when the relay call was leased; the answer budget counts from it. */
  startedAt: number;
  /** Runs one cloud call at a time across relay lanes; absent means no limit. */
  cloudGate?: <T>(run: () => Promise<T>) => Promise<T>;
}

/** What one entry did: skipped (not usable), answered, failed with a reason, or blocked by the secret scan. */
type Step =
  | { kind: "skip" }
  | { kind: "ok"; result: NeutralResult }
  | { kind: "failed"; reason: RelayFailureReason }
  | { kind: "secret"; guard: SecretGuard };

const SKIP: Step = { kind: "skip" };

function failed(reason: RelayFailureReason): Step {
  return { kind: "failed", reason };
}

function okStep(
  engine: "local" | "cloud",
  posted: Extract<AdapterOutcome, { kind: "ok" }>,
): Step {
  return {
    kind: "ok",
    result: { v: 2, engine, text: posted.text, usage: posted.usage },
  };
}

/** The abort timeout of one entry: its deadline or the answer budget left, whichever is smaller; null when the budget is spent. */
function entryTimeoutMs(entry: RouteEntry, deps: RouteDeps): number | null {
  const left = deps.startedAt + RELAY_ANSWER_BUDGET_MS - deps.clock.now();
  if (left <= 0) return null;
  return Math.min(entry.deadline_ms, left);
}

/** True when the local server's model list has an id. A usable answer is reused for PROBE_CACHE_MS. */
async function localUsable(deps: RouteDeps): Promise<boolean> {
  const server = localModelUrl(deps.settings, "");
  const now = deps.clock.now();
  const cached = deps.cache.probe;
  if (
    cached !== undefined &&
    cached.server === server &&
    now - cached.at < PROBE_CACHE_MS
  )
    return true;
  const probe = await probeModel(deps.settings, deps.fetch, deps.permissions);
  if (!probe.ok) return false;
  deps.cache.probe = { server, at: now };
  return true;
}

function sendLocal(
  entry: RouteEntry,
  request: NeutralRequest,
  deps: RouteDeps,
  model: string,
): Promise<AdapterOutcome> {
  const timeoutMs = entryTimeoutMs(entry, deps);
  if (timeoutMs === null)
    return Promise.resolve({ kind: "failure", reason: "timeout" });
  return adaptersByKind.openai.call(
    request,
    { baseUrl: localModelUrl(deps.settings, "/v1"), model, key: "" },
    deps.fetch,
    AbortSignal.timeout(timeoutMs),
  );
}

function isDropped(posted: AdapterOutcome): boolean {
  return posted.kind === "failure" && posted.connectionDropped === true;
}

/**
 * Maps a failed local call to its route reason. A busy server (503) and a deadline abort have their own reasons.
 * A local call has no cloud key or account: a refused key, no credit and a missing model are all posted as
 * model_error, whose copy names the local model and has no cloud wording or cloud key action.
 */
function localReason(failure: AdapterFailure): RelayFailureReason {
  if (failure.status === LOCAL_BUSY_STATUS) return "local_busy";
  switch (failure.reason) {
    case "timeout":
      return "local_timeout";
    case "refused":
      return "local_unreachable";
    case "auth":
    case "no_credit":
    case "model_error":
    case "model_not_found":
      return "model_error";
    case "model_rejected":
      return "model_rejected";
    case "too_large":
      return "too_large";
  }
}

async function runLocal(
  entry: RouteEntry,
  request: NeutralRequest,
  deps: RouteDeps,
): Promise<Step> {
  // The local model takes text only: an image request skips it.
  if (request.images.length > 0) return SKIP;
  if (!(await hasHostPermission(deps.permissions, deps.settings))) return SKIP;
  if (!(await localUsable(deps))) return failed("local_unreachable");
  const resolved = await resolveLocalModel(
    entry.model,
    deps.settings,
    deps.fetch,
    deps.cache.model,
    REQUEST_TIMEOUT_MS,
  );
  if (resolved === null) return failed("model_error");
  let posted = await sendLocal(entry, request, deps, resolved.name);
  if (isDropped(posted)) {
    // Refused or dropped: probe again, then send the same call once more. A second drop is unreachable.
    delete deps.cache.probe;
    if (!(await localUsable(deps))) return failed("local_unreachable");
    posted = await sendLocal(entry, request, deps, resolved.name);
    if (isDropped(posted)) return failed("local_unreachable");
  }
  if (posted.kind === "ok") return okStep("local", posted);
  return failed(localReason(posted));
}

/** Origin pattern of a cloud base URL for the host permission; null when the URL does not parse. */
export function cloudOriginPattern(baseUrl: string): string | null {
  try {
    return `${new URL(baseUrl).origin}/*`;
  } catch {
    return null;
  }
}

/** The first secret finding in the system text, else in the user text; null when neither has one. */
export function guardBlocks(request: NeutralRequest): SecretGuard | null {
  const inSystem = scanSecrets(request.system)[0];
  if (inSystem !== undefined) return { rule: inSystem.rule, foundIn: "system" };
  const inUser = scanSecrets(request.user)[0];
  if (inUser !== undefined) return { rule: inUser.rule, foundIn: "user" };
  return null;
}

/** The posted reason of one failed cloud call: a dropped connection is offline; auth is key_rejected; every other cloud failure is cloud_error. */
export function relayReasonOf(failure: AdapterFailure): RelayFailureReason {
  if (failure.connectionDropped === true) return "offline";
  switch (failure.reason) {
    case "auth":
      return "key_rejected";
    case "no_credit":
    case "model_not_found":
    case "too_large":
    case "model_rejected":
      return failure.reason;
    case "timeout":
    case "refused":
    case "model_error":
      return "cloud_error";
  }
}

async function runCloud(
  entry: RouteEntry,
  request: NeutralRequest,
  deps: RouteDeps,
  backoffMs: number,
): Promise<Step> {
  const key = deps.key;
  if (key === null) return failed("no_key");
  const pattern = cloudOriginPattern(key.baseUrl);
  const granted =
    pattern !== null &&
    (await deps.permissions.contains({ origins: [pattern] }));
  if (!granted) return failed("permission_missing");
  const guard = guardBlocks(request);
  if (guard !== null) return { kind: "secret", guard };
  // Checked when the gate hands over the turn, not earlier: a call that waited for the cloud lane may no longer fit the budget.
  const send = (): Promise<AdapterOutcome> => {
    const timeoutMs = entryTimeoutMs(entry, deps);
    if (timeoutMs === null)
      return Promise.resolve({ kind: "failure", reason: "timeout" });
    return adaptersByKind[key.kind].call(
      request,
      { baseUrl: key.baseUrl, model: entry.model, key: key.apiKey },
      deps.fetch,
      AbortSignal.timeout(timeoutMs),
      { retry: { backoffMs }, omitTemperature: true },
    );
  };
  const posted = await (deps.cloudGate ? deps.cloudGate(send) : send());
  if (posted.kind === "ok") return okStep("cloud", posted);
  return failed(relayReasonOf(posted));
}

function runEntry(
  entry: RouteEntry,
  request: NeutralRequest,
  deps: RouteDeps,
  backoffMs: number,
): Promise<Step> {
  if (entry.engine === "local") return runLocal(entry, request, deps);
  if (entry.engine === "cloud")
    return runCloud(entry, request, deps, backoffMs);
  return Promise.resolve(SKIP);
}

/** A cloud failure that stops the later cloud entries: the same key or host would fail again. */
const CLOUD_STOP_REASONS: readonly RelayFailureReason[] = [
  "no_credit",
  "key_rejected",
  "permission_missing",
  "no_key",
];

/** With several failed entries, the first of these found in the attempts is posted; otherwise all_failed. */
const FINAL_REASON_PRIORITY: readonly RelayFailureReason[] = [
  "no_credit",
  "key_rejected",
  "model_not_found",
  "permission_missing",
  "no_key",
];

/** No entry ran: no_engine; one ran: its reason; two or more ran and all failed: the priority reason or all_failed. */
function finalReason(attempts: readonly RelayAttempt[]): RelayFailureReason {
  const [first, ...rest] = attempts;
  if (first === undefined) return "no_engine";
  if (rest.length === 0) return first.reason;
  return (
    FINAL_REASON_PRIORITY.find((reason) =>
      attempts.some((attempt) => attempt.reason === reason),
    ) ?? "all_failed"
  );
}

/**
 * Runs the leased call's chain from the first entry whose engine is the call target (else from entry 0)
 * and returns the outcome with the attempts that failed. The answer is the first usable entry's answer.
 */
export async function runRoute(
  call: RelayCall,
  request: NeutralRequest,
  deps: RouteDeps,
): Promise<RouteRun> {
  const entries = call.route?.entries ?? [];
  const backoffMs = call.route?.cloud_retry_backoff_ms ?? 0;
  const found = entries.findIndex((entry) => entry.engine === call.target);
  const attempts: RelayAttempt[] = [];
  let cloudStopped = false;
  // Entries run one after another: each one waits for the one before it to fail.
  for (const entry of entries.slice(found === -1 ? 0 : found)) {
    if (cloudStopped && entry.engine === "cloud") continue;
    const step = await runEntry(entry, request, deps, backoffMs);
    if (step.kind === "skip") continue;
    if (step.kind === "ok")
      return { outcome: { kind: "ok", result: step.result }, attempts };
    if (step.kind === "secret") {
      return {
        outcome: {
          kind: "failure",
          reason: "secret_blocked",
          guard: step.guard,
        },
        attempts,
      };
    }
    attempts.push({ reason: step.reason, tier: entry.tier });
    if (CLOUD_STOP_REASONS.includes(step.reason)) cloudStopped = true;
  }
  return {
    outcome: { kind: "failure", reason: finalReason(attempts) },
    attempts,
  };
}
