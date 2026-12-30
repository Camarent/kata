/**
 * Runs one leased call down its add-on chain: the tier entries the core sent, in order, from the first
 * entry whose engine is the call target. Each entry gets an abort timeout of its deadline or the answer
 * budget left, whichever is smaller; the local entries run in routeLocal and the verdict of a failed call
 * in routeVerdict. A usable entry that fails hands over to the next one; secret_blocked returns at once.
 * The cloud entries of the chain run the person's level list once (runCloudLevel).
 */

import { USAGE_MODEL_MAX_CHARS } from "./cloudAdapters";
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
import type {
  RelayAttempt,
  RelayCall,
  RelayFailureReason,
  RelayRouteEntry,
  SecretGuard,
} from "./coreClientRelay";
import type { EngineName, NeutralRequest, NeutralResult } from "./neutral";
import type { EngineMissing, ModelFallback } from "./engineStatus";
import type { EngineOrder } from "./engineOrder";
import { runLocal, type LocalDeps } from "./routeLocal";
import { verdictOf, type RouteFacts } from "./routeVerdict";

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
export interface RouteDeps extends LocalDeps {
  /** The stored setups and the level lists; an empty list of setups means no stored key. */
  setups: CloudSetups;
  /** Runs one cloud call at a time across relay lanes; absent means no limit. */
  cloudGate?: <T>(run: () => Promise<T>) => Promise<T>;
  /** Runs each local entry under the local limit across relay lanes; absent means no limit. */
  localGate?: <T>(run: () => Promise<T>) => Promise<T>;
  /** The saved engine order; absent means auto. */
  order?: EngineOrder;
}

/** What the chain has done so far; one value per runRoute call, shared by its entries. */
interface RunState {
  attempts: RelayAttempt[];
  facts: RouteFacts;
  answer: LevelAnswer | null;
  listRan: boolean;
  /** True when the answer budget ran out before a cloud turn could fit a full cloud call. */
  budgetOut: boolean;
  /** True when a model was already sent the call. */
  sent: boolean;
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
 * Runs the cloud entry as the person's level list and folds its tries into the run state. Returns the run
 * when the chain ends here (secret_blocked or an answer); null when the chain goes on to the next entry.
 */
async function runCloudEntry(
  entry: RelayRouteEntry,
  route: NonNullable<RelayCall["route"]>,
  request: NeutralRequest,
  deps: RouteDeps,
  state: RunState,
): Promise<RouteRun | null> {
  state.listRan = true;
  const backoffMs = route.cloud_retry_backoff_ms ?? 0;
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
      attempts: state.attempts,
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
      attempts: [...state.attempts, ...posted],
      fallback: null,
      answer: answeredRecord(list.answeredBy),
    };
  // A list whose every entry cannot read the images tried no setup: the request is named as the images.
  if (list.reason === "no_vision") {
    state.facts.skips.add("images");
    return null;
  }
  const tried = listAttempts.flatMap((attempt) => {
    const stored = storedTry(attempt);
    return stored === null ? [] : [stored];
  });
  if (tried.length > 0)
    state.answer = { kind: "failed", tries: tried, at: deps.clock.now() };
  if (listAttempts.some((attempt) => attempt.sent)) state.sent = true;
  // A cloud turn that can no longer fit a full cloud call in the answer budget is the engine's own
  // timeout: the tries that were sent stay posted, and the entries after it may still fit.
  if (list.reason === "timeout") {
    state.attempts.push(...posted);
    state.budgetOut = true;
    return null;
  }
  if (listAttempts.length === 0)
    state.attempts.push({ reason: list.reason, tier: entry.tier });
  else state.attempts.push(...posted);
  return null;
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
  const state: RunState = {
    attempts: [],
    facts: { skips: new Set(), localDown: false, localNoModel: false, localReached: null },
    answer: null,
    listRan: false,
    budgetOut: false,
    sent: false,
  };
  // Entries run one after another: each one waits for the one before it to fail.
  for (const entry of chain) {
    if (entry.engine === "cloud") {
      if (route === undefined || state.listRan) continue;
      const done = await runCloudEntry(entry, route, request, deps, state);
      if (done !== null) return done;
      continue;
    }
    if (entry.engine !== "local") continue;
    const step =
      deps.localGate === undefined
        ? await runLocal(entry, request, deps)
        : await deps.localGate(() => runLocal(entry, request, deps));
    if (step.kind === "skip") {
      if (step.cause !== undefined) state.facts.skips.add(step.cause);
      continue;
    }
    if (step.kind === "ok")
      return {
        outcome: { kind: "ok", result: step.result },
        attempts: state.attempts,
        fallback: step.fallback,
        answer: state.answer,
      };
    // No answer budget left for this entry: the engine's own timeout. No request was sent for it, so it
    // posts no attempt; a later entry may still fit.
    if (step.reason === "timeout") {
      state.budgetOut = true;
      continue;
    }
    state.attempts.push({ reason: step.reason, tier: entry.tier });
    if (step.local === "reached") state.sent = true;
    if (step.local === "down") state.facts.localDown = true;
    if (step.local === "no_model") state.facts.localNoModel = true;
    if (step.local === "reached") state.facts.localReached = step.reason;
  }
  // The engine's own budget timeout is reported when no entry after it answered; its attempts are the
  // entries that were sent the call, and none when no model was.
  if (state.budgetOut)
    return {
      outcome: { kind: "failure", reason: "timeout" },
      attempts: state.sent ? state.attempts : [],
      fallback: null,
      answer: state.answer,
    };
  const verdict = verdictOf(
    state.facts,
    chain,
    state.attempts,
    deps.setups.setups.length > 0,
  );
  return {
    outcome: {
      kind: "failure",
      reason: verdict.reason,
      ...(verdict.missing === undefined ? {} : { missing: verdict.missing }),
    },
    attempts: state.attempts,
    fallback: null,
    answer: state.answer,
  };
}
