/**
 * Runs one leased call down its add-on chain: the tier entries the core sent, in order, from the first
 * entry whose engine is the call target. Each entry gets an abort timeout of its deadline or the answer
 * budget left, whichever is smaller. A usable entry that fails hands over to the next one; secret_blocked
 * returns at once. The cloud entries of the chain run the person's level list once (runCloudLevel).
 */

import { adaptersByKind, USAGE_MODEL_MAX_CHARS, type AdapterOutcome } from "./cloudAdapters";
import {
  runCloudLevel,
  type AnsweredBy,
  type CloudTry,
} from "./cloudLevel";
import {
  isTryReason,
  type LevelAnswer,
  type StoredTry,
} from "./answeredBy";
import type { CloudSetups } from "./cloudSetups";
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
  /** One entry per tried setup that failed, in chain order, under the tier name of its cloud entry. */
  attempts: RelayAttempt[];
  /** The model the local server did not list, when a local answer used another one; null otherwise. */
  fallback: ModelFallback | null;
  /** The answered-by record of the level list when a setup was tried; null when no setup was tried. */
  answer: LevelAnswer | null;
}

/** Everything runRoute reaches outside itself. The caller builds each one; there is no default. */
export interface RouteDeps {
  fetch: typeof fetch;
  permissions: Pick<HostPermissionsApi, "contains">;
  clock: EngineClock;
  cache: EngineCache;
  settings: LocalModelSettings;
  /** The stored setups and the level lists; an empty list of setups means no stored key. */
  setups: CloudSetups;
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

/** What one local entry did: skipped (not usable), answered, or failed with a reason. */
type Step =
  | { kind: "skip"; cause?: SkipCause }
  | { kind: "ok"; result: NeutralResult; fallback: ModelFallback | null }
  | { kind: "failed"; reason: RelayFailureReason; local?: LocalState };

function skip(cause: SkipCause): Step {
  return { kind: "skip", cause };
}

function okStep(
  posted: Extract<AdapterOutcome, { kind: "ok" }>,
  fallback: ModelFallback | null,
): Step {
  return {
    kind: "ok",
    result: { v: 2, engine: "local", text: posted.text, usage: posted.usage },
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

/** Null when no answer budget is left: the engine's own timeout, no request is sent. */
function sendLocal(
  entry: RelayRouteEntry,
  request: NeutralRequest,
  deps: RouteDeps,
  model: string,
): Promise<AdapterOutcome | null> {
  const timeoutMs = entryTimeoutMs(entry, deps);
  if (timeoutMs === null) return Promise.resolve(null);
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
  // No answer budget left: the engine's own timeout, not a local answer.
  if (posted === null) return { kind: "failed", reason: "timeout" };
  if (isDropped(posted)) {
    // Refused or dropped: probe again, then send the same call once more. A second drop is unreachable.
    delete deps.cache.probe;
    if (!(await localUsable(deps)))
      return { kind: "failed", reason: "local_unreachable", local: "down" };
    posted = await sendLocal(entry, request, deps, resolved.name);
    if (posted === null) return { kind: "failed", reason: "timeout" };
    if (isDropped(posted))
      return { kind: "failed", reason: "local_unreachable", local: "down" };
  }
  if (posted.kind === "ok") return okStep(posted, resolved.fallback);
  return { kind: "failed", reason: localReason(posted), local: "reached" };
}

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
    // An image request no cloud setup reads (none tried) is named as the images.
    if (facts.skips.has("images") && (!keyStored || attempts.length === 0))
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

/** A list try as a posted attempt under the tier name; a try the entry skipped (no_vision) or never sent (budget timeout) is no attempt. */
function postedAttempt(
  attempt: CloudTry,
  tier: string,
): RelayAttempt | null {
  if (attempt.reason === "no_vision" || attempt.reason === "timeout") return null;
  return { reason: attempt.reason, tier };
}

/** A list try as a stored try; null for a reason the answered-by record does not carry. */
function storedTry(attempt: CloudTry): StoredTry | null {
  if (!isTryReason(attempt.reason)) return null;
  return {
    setupName: attempt.setupName,
    model: attempt.model,
    reason: attempt.reason,
  };
}

/** The answered-by record of the setup that answered; because is the first try that did not answer. */
function answeredRecord(by: AnsweredBy): LevelAnswer {
  const first = by.because;
  const because =
    first === null || !isTryReason(first.reason)
      ? null
      : { setupName: first.setupName, reason: first.reason };
  return {
    kind: "answered",
    setupName: by.setupName,
    model: by.model,
    at: by.at,
    because,
  };
}

/** The posted result names the model that answered in usage.model; a reply with no token counts posts zero counts. */
function namedModel(result: NeutralResult, model: string): NeutralResult {
  const counts = result.usage ?? { input_tokens: 0, output_tokens: 0 };
  return { ...result, usage: { ...counts, model: model.slice(0, USAGE_MODEL_MAX_CHARS) } };
}

/**
 * Runs the leased call's chain (chainToRun) and returns the outcome with the attempts that failed. The answer
 * is the first usable entry's answer; fallback is the local model fallback of that answer. The cloud entries
 * run the person's level list once; a local entry after them still runs, also after a cloud turn that ran out
 * of answer budget: the engine's own timeout is reported only when no later entry answers.
 */
export async function runRoute(
  call: RelayCall,
  request: NeutralRequest,
  deps: RouteDeps,
): Promise<RouteRun> {
  const route = call.route;
  const chain = chainToRun(
    route?.entries ?? [],
    deps.order ?? "auto",
    call.target,
  );
  const backoffMs = route?.cloud_retry_backoff_ms ?? 0;
  const attempts: RelayAttempt[] = [];
  const facts: RouteFacts = {
    skips: new Set(),
    localDown: false,
    localNoModel: false,
    localReached: null,
  };
  let answer: LevelAnswer | null = null;
  let listRan = false;
  /** True when the answer budget ran out before a cloud turn could fit a full cloud call. */
  let budgetOut = false;
  /** True when a model was already sent the call. */
  let sent = false;
  // Entries run one after another: each one waits for the one before it to fail.
  for (const entry of chain) {
    if (entry.engine === "cloud") {
      if (listRan || route === undefined) continue;
      listRan = true;
      const list = await runCloudLevel(
        route.level,
        request,
        deps.setups,
        { deadlineMs: entry.deadline_ms, backoffMs },
        deps,
      );
      if (list.kind === "secret_blocked")
        return {
          outcome: { kind: "failure", reason: "secret_blocked", guard: list.guard },
          attempts,
          fallback: null,
          answer: null,
        };
      const listAttempts: readonly CloudTry[] = list.attempts;
      const posted = listAttempts.flatMap((attempt) => {
        const found = postedAttempt(attempt, entry.tier);
        return found === null ? [] : [found];
      });
      if (list.kind === "ok")
        return {
          outcome: {
            kind: "ok",
            result: namedModel(list.result, list.answeredBy.model),
          },
          attempts: [...attempts, ...posted],
          fallback: null,
          answer: answeredRecord(list.answeredBy),
        };
      // A list whose every entry cannot read the images tried no setup: the request is named as the images.
      if (list.reason === "no_vision") {
        facts.skips.add("images");
        continue;
      }
      const tried = listAttempts.flatMap((attempt) => {
        const stored = storedTry(attempt);
        return stored === null ? [] : [stored];
      });
      if (tried.length > 0)
        answer = { kind: "failed", tries: tried, at: deps.clock.now() };
      if (listAttempts.some((attempt) => attempt.sent)) sent = true;
      // A cloud turn that can no longer fit a full cloud call in the answer budget is the engine's own
      // timeout: the tries that were sent stay posted, and the entries after it may still fit.
      if (list.reason === "timeout") {
        attempts.push(...posted);
        budgetOut = true;
        continue;
      }
      if (listAttempts.length === 0)
        attempts.push({ reason: list.reason, tier: entry.tier });
      else attempts.push(...posted);
      continue;
    }
    const step = await runEntry(entry, request, deps);
    if (step.kind === "skip") {
      if (step.cause !== undefined) facts.skips.add(step.cause);
      continue;
    }
    if (step.kind === "ok")
      return {
        outcome: { kind: "ok", result: step.result },
        attempts,
        fallback: step.fallback,
        answer,
      };
    // No answer budget left for this entry: the engine's own timeout. No request was sent for it, so it
    // posts no attempt; a later entry may still fit.
    if (step.reason === "timeout") {
      budgetOut = true;
      continue;
    }
    attempts.push({ reason: step.reason, tier: entry.tier });
    if (step.local === "reached") sent = true;
    if (step.local === "down") facts.localDown = true;
    if (step.local === "no_model") facts.localNoModel = true;
    if (step.local === "reached") facts.localReached = step.reason;
  }
  // The engine's own budget timeout is reported when no entry after it answered; its attempts are the
  // entries that were sent the call, and none when no model was.
  if (budgetOut)
    return {
      outcome: { kind: "failure", reason: "timeout" },
      attempts: sent ? attempts : [],
      fallback: null,
      answer,
    };
  const verdict = verdictOf(facts, chain, attempts, deps.setups.setups.length > 0);
  return {
    outcome: {
      kind: "failure",
      reason: verdict.reason,
      ...(verdict.missing === undefined ? {} : { missing: verdict.missing }),
    },
    attempts,
    fallback: null,
    answer,
  };
}

/** One local entry: its engine runs here; a cloud entry is run by runRoute as the level list. */
function runEntry(
  entry: RelayRouteEntry,
  request: NeutralRequest,
  deps: RouteDeps,
): Promise<Step> {
  if (entry.engine === "local") return runLocal(entry, request, deps);
  return Promise.resolve({ kind: "skip" });
}
