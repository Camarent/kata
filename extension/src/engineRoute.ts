/**
 * Runs one leased call down its add-on chain: the tier entries the core sent, in order, from the first
 * entry whose engine is the call target. Each entry gets an abort timeout of its deadline or the answer
 * budget left, whichever is smaller. A usable entry that fails hands over to the next one; secret_blocked
 * returns at once.
 */

import { adaptersByKind, type AdapterOutcome } from "./cloudAdapters";
import { cloudOriginPattern, guardBlocks, relayReasonOf } from "./cloudLevel";
import type { StoredCloudKey } from "./cloudKey";
import { RELAY_ANSWER_BUDGET_MS, REQUEST_TIMEOUT_MS } from "./config";
import type { EngineCache, EngineClock } from "./engine";
import type {
  RelayAttempt,
  RelayCall,
  RelayFailureReason,
  RelayRouteEntry,
  SecretGuard,
} from "./coreClientRelay";
import {
  localModelUrl,
  probeModel,
  type LocalModelSettings,
} from "./localModel";
import {
  hasHostPermission,
  type HostPermissionsApi,
} from "./localModelPermission";
import type { EngineName, NeutralRequest, NeutralResult } from "./neutral";
import type { EngineMissing, ModelFallback } from "./engineStatus";
import type { EngineOrder } from "./engineOrder";
import { CLOUD_ONLY_LEVEL, modelForClass } from "./modelLevels";
import { resolveLocalModel } from "./relayModel";

/** How long a local probe answer is reused before the server is probed again. */
const PROBE_CACHE_MS = 30000;
/** HTTP status a local server answers when it is busy. */
const LOCAL_BUSY_STATUS = 503;

type AdapterFailure = Extract<AdapterOutcome, { kind: "failure" }>;

type RouteOutcome =
  | { kind: "ok"; result: NeutralResult }
  | {
      kind: "failure";
      reason: RelayFailureReason;
      guard?: SecretGuard;
      missing?: EngineMissing;
    };

interface RouteRun {
  outcome: RouteOutcome;
  /** One entry per entry that ran and failed, in chain order. */
  attempts: RelayAttempt[];
  /** The model the local server did not list, when a local answer used another one; null otherwise. */
  fallback: ModelFallback | null;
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
  /** The saved engine order; absent means auto. */
  order?: EngineOrder;
}

/** Why a local entry did not run. */
type SkipCause = "permission" | "images" | "cloud_only";

/** What a local entry that ran found: the server down (refused or dropped twice), no model listed, or the model answered with a failure. */
type LocalState = "down" | "no_model" | "reached";

/** What one entry did: skipped (not usable), answered, failed with a reason, or blocked by the secret scan. */
type Step =
  | { kind: "skip"; cause?: SkipCause }
  | { kind: "ok"; result: NeutralResult; fallback: ModelFallback | null }
  | { kind: "failed"; reason: RelayFailureReason; local?: LocalState }
  | { kind: "secret"; guard: SecretGuard };

function skip(cause: SkipCause): Step {
  return { kind: "skip", cause };
}

function failed(reason: RelayFailureReason): Step {
  return { kind: "failed", reason };
}

function okStep(
  engine: "local" | "cloud",
  posted: Extract<AdapterOutcome, { kind: "ok" }>,
  fallback: ModelFallback | null,
): Step {
  return {
    kind: "ok",
    result: { v: 2, engine, text: posted.text, usage: posted.usage },
    fallback,
  };
}

/** The abort timeout of one entry: its deadline or the answer budget left, whichever is smaller; null when the budget is spent. */
function entryTimeoutMs(
  entry: RelayRouteEntry,
  deps: RouteDeps,
): number | null {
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
  entry: RelayRouteEntry,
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
  entry: RelayRouteEntry,
  request: NeutralRequest,
  deps: RouteDeps,
): Promise<Step> {
  // The local model takes text only: an image request skips it.
  if (request.images.length > 0) return skip("images");
  const level = modelForClass(deps.settings.models, request.task_class);
  if (level === CLOUD_ONLY_LEVEL) return skip("cloud_only");
  if (!(await hasHostPermission(deps.permissions, deps.settings)))
    return skip("permission");
  if (!(await localUsable(deps)))
    return { kind: "failed", reason: "local_unreachable", local: "down" };
  const resolved = await resolveLocalModel(
    level,
    deps.settings,
    deps.fetch,
    deps.cache.model,
    REQUEST_TIMEOUT_MS,
  );
  if (resolved === null)
    return { kind: "failed", reason: "model_error", local: "no_model" };
  let posted = await sendLocal(entry, request, deps, resolved.name);
  if (isDropped(posted)) {
    // Refused or dropped: probe again, then send the same call once more. A second drop is unreachable.
    delete deps.cache.probe;
    if (!(await localUsable(deps)))
      return { kind: "failed", reason: "local_unreachable", local: "down" };
    posted = await sendLocal(entry, request, deps, resolved.name);
    if (isDropped(posted))
      return { kind: "failed", reason: "local_unreachable", local: "down" };
  }
  if (posted.kind === "ok") return okStep("local", posted, resolved.fallback);
  return { kind: "failed", reason: localReason(posted), local: "reached" };
}

/** The model a cloud entry calls: the entry's own, or the stored key's when the entry names none. */
function cloudModelOf(entry: RelayRouteEntry, key: StoredCloudKey): string {
  return entry.model === undefined || entry.model === ""
    ? key.model
    : entry.model;
}

async function runCloud(
  entry: RelayRouteEntry,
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
      {
        baseUrl: key.baseUrl,
        model: cloudModelOf(entry, key),
        key: key.apiKey,
      },
      deps.fetch,
      AbortSignal.timeout(timeoutMs),
      { retry: { backoffMs }, omitTemperature: true },
    );
  };
  const posted = await (deps.cloudGate ? deps.cloudGate(send) : send());
  if (posted.kind === "ok") return okStep("cloud", posted, null);
  return failed(relayReasonOf(posted));
}

function runEntry(
  entry: RelayRouteEntry,
  request: NeutralRequest,
  deps: RouteDeps,
  backoffMs: number,
): Promise<Step> {
  if (entry.engine === "local") return runLocal(entry, request, deps);
  if (entry.engine === "cloud")
    return runCloud(entry, request, deps, backoffMs);
  return Promise.resolve({ kind: "skip" });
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

/** What the entries that ran found, for the missing note of a failed call. */
interface RouteFacts {
  skips: Set<SkipCause>;
  localDown: boolean;
  localNoModel: boolean;
  /** The reason of a local model that answered with a failure; null when no local model answered. */
  localReached: RelayFailureReason | null;
}

/** The posted reason of a failed call and its missing note (absent when the table gives none). */
interface RouteVerdict {
  reason: RelayFailureReason;
  missing?: EngineMissing;
}

/**
 * The entries to run, in order: the engine order first ("cloud" puts the cloud entries before the local
 * ones; "local" and "auto" keep the chain). Auto then starts at the first entry whose engine is the call target.
 */
function chainToRun(
  entries: readonly RelayRouteEntry[],
  order: EngineOrder,
  target: EngineName,
): readonly RelayRouteEntry[] {
  const ordered =
    order === "cloud"
      ? [
          ...entries.filter((entry) => entry.engine === "cloud"),
          ...entries.filter((entry) => entry.engine !== "cloud"),
        ]
      : entries;
  if (order !== "auto") return ordered;
  const found = ordered.findIndex((entry) => entry.engine === target);
  return ordered.slice(found === -1 ? 0 : found);
}

/**
 * The posted reason and missing note of a failed call with no answer. The first line that fits wins;
 * the lines about a local server that answered with a failure come last.
 */
function verdictOf(
  facts: RouteFacts,
  chain: readonly RelayRouteEntry[],
  attempts: readonly RelayAttempt[],
  keyStored: boolean,
): RouteVerdict {
  if (facts.localReached === null) {
    if (facts.skips.has("permission"))
      return { reason: "no_engine", missing: "local_permission" };
    if (facts.skips.has("images") && !keyStored)
      return { reason: "no_engine", missing: "images" };
    if (attempts.some((attempt) => attempt.reason === "permission_missing"))
      return { reason: "permission_missing", missing: "permission" };
    const hasCloud = chain.some((entry) => entry.engine === "cloud");
    // A local-only chain with its server down falls through to local_unreachable below.
    if (!keyStored && hasCloud && (facts.localDown || facts.localNoModel))
      return { reason: "no_engine", missing: "both" };
    const hasLocal = chain.some((entry) => entry.engine === "local");
    if (
      !keyStored &&
      chain.length > 0 &&
      (!hasLocal || facts.skips.has("cloud_only"))
    )
      return { reason: "no_key", missing: "cloud" };
    const localOnly = chain.length > 0 && !hasCloud;
    if (localOnly && facts.localDown)
      return { reason: "local_unreachable", missing: "local" };
    if (attempts.length === 0) return { reason: "no_engine", missing: "both" };
  } else if (!keyStored) {
    return { reason: facts.localReached };
  }
  const reason = finalReason(attempts);
  if (reason === "permission_missing") return { reason, missing: "permission" };
  if (reason === "no_key") return { reason, missing: "cloud" };
  return { reason };
}

/**
 * Runs the leased call's chain (chainToRun) and returns the outcome with the attempts that failed. The answer
 * is the first usable entry's answer; fallback is the local model fallback of that answer.
 */
export async function runRoute(
  call: RelayCall,
  request: NeutralRequest,
  deps: RouteDeps,
): Promise<RouteRun> {
  const chain = chainToRun(
    call.route?.entries ?? [],
    deps.order ?? "auto",
    call.target,
  );
  const backoffMs = call.route?.cloud_retry_backoff_ms ?? 0;
  const attempts: RelayAttempt[] = [];
  const facts: RouteFacts = {
    skips: new Set(),
    localDown: false,
    localNoModel: false,
    localReached: null,
  };
  let cloudStopped = false;
  // Entries run one after another: each one waits for the one before it to fail.
  for (const entry of chain) {
    if (cloudStopped && entry.engine === "cloud") continue;
    const step = await runEntry(entry, request, deps, backoffMs);
    if (step.kind === "skip") {
      if (step.cause !== undefined) facts.skips.add(step.cause);
      continue;
    }
    if (step.kind === "ok")
      return {
        outcome: { kind: "ok", result: step.result },
        attempts,
        fallback: step.fallback,
      };
    if (step.kind === "secret") {
      return {
        outcome: {
          kind: "failure",
          reason: "secret_blocked",
          guard: step.guard,
        },
        attempts,
        fallback: null,
      };
    }
    attempts.push({ reason: step.reason, tier: entry.tier });
    if (step.local === "down") facts.localDown = true;
    if (step.local === "no_model") facts.localNoModel = true;
    if (step.local === "reached") facts.localReached = step.reason;
    if (CLOUD_STOP_REASONS.includes(step.reason)) cloudStopped = true;
  }
  const verdict = verdictOf(facts, chain, attempts, deps.key !== null);
  return {
    outcome: {
      kind: "failure",
      reason: verdict.reason,
      ...(verdict.missing === undefined ? {} : { missing: verdict.missing }),
    },
    attempts,
    fallback: null,
  };
}
