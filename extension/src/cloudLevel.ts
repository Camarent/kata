/**
 * Runs one cloud level list: the entries of one level, in order. Each entry is tried with its own setup's
 * address, key and model. A failure in the pass-on list hands over to the next entry; any other failure stops
 * the list. The secret scan runs once before the list, and the cloud gate is taken once for the whole list.
 */

import { adaptersByKind, type AdapterOutcome } from "./cloudAdapters";
import { CLOUD_CALL_TIMEOUT_MS, RELAY_ANSWER_BUDGET_MS } from "./config";
import type { CloudLevel, CloudSetup, CloudSetups, LevelEntry } from "./cloudSetups";
import type { RelayFailureReason, SecretGuard } from "./coreClientRelay";
import type { RouteDeps } from "./engineRoute";
import type { NeutralRequest, NeutralResult } from "./neutral";
import { scanSecrets } from "./secretScan";

type AdapterFailure = Extract<AdapterOutcome, { kind: "failure" }>;

/** Why one try did not answer: a route reason, or no_vision when the entry cannot read the request's images. */
export type LevelReason = RelayFailureReason | "no_vision";

/** One try that did not answer: the setup, its model and the reason. */
export interface CloudTry {
  setupName: string;
  model: string;
  reason: LevelReason;
  /** True when the request was sent to the setup's address; false for a skip, a permission stop or a budget stop. */
  sent: boolean;
}

/** The try that answered. because is the first passed-over try, or null when the first entry answered. */
export interface AnsweredBy {
  setupName: string;
  model: string;
  at: number;
  because: { setupName: string; reason: LevelReason } | null;
}

export type CloudLevelRun =
  | { kind: "ok"; result: NeutralResult; answeredBy: AnsweredBy; attempts: CloudTry[] }
  | { kind: "secret_blocked"; guard: SecretGuard }
  | { kind: "failure"; reason: LevelReason; attempts: CloudTry[] };

/** The deadline and the retry backoff of the tier the level list serves. */
export interface CloudLevelTier {
  deadlineMs: number;
  backoffMs: number;
}

/** The route dependencies a cloud level list reaches; the same objects RouteDeps carries. */
export type CloudLevelDeps = Pick<RouteDeps, "fetch" | "permissions" | "clock" | "startedAt" | "cloudGate">;

/** Reasons that hand the request to the next entry. Any other reason stops the list. */
const PASS_ON_REASONS: readonly LevelReason[] = ["no_credit", "key_rejected", "offline", "cloud_error", "no_vision"];

type EntryStep =
  | { kind: "ok"; result: NeutralResult }
  | { kind: "failed"; reason: LevelReason; sent: boolean };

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

/** The reason of a list that ran out of entries: the last real failure, or no_vision when every entry was skipped. */
function exhaustedReason(attempts: readonly CloudTry[]): LevelReason {
  const tried = attempts.filter((attempt) => attempt.reason !== "no_vision");
  const last = tried[tried.length - 1];
  return last?.reason ?? "no_vision";
}

/** One entry: skipped for images it cannot read, refused by its permission, out of budget, or sent to its own address. */
async function tryEntry(
  entry: LevelEntry,
  setup: CloudSetup,
  request: NeutralRequest,
  tier: CloudLevelTier,
  deps: CloudLevelDeps,
  needsFullCall: boolean,
): Promise<EntryStep> {
  if (request.images.length > 0 && entry.readsImages === false)
    return { kind: "failed", reason: "no_vision", sent: false };
  const pattern = cloudOriginPattern(setup.baseUrl);
  const granted = pattern !== null && (await deps.permissions.contains({ origins: [pattern] }));
  if (!granted) return { kind: "failed", reason: "permission_missing", sent: false };
  const left = deps.startedAt + RELAY_ANSWER_BUDGET_MS - deps.clock.now();
  // A spent budget, and a lane wait that left less than a full cloud call, are the engine's own timeout, not a
  // cloud answer.
  if (left <= 0 || (needsFullCall && left < Math.min(tier.deadlineMs, CLOUD_CALL_TIMEOUT_MS)))
    return { kind: "failed", reason: "timeout", sent: false };
  const posted = await adaptersByKind[setup.kind].call(
    request,
    { baseUrl: setup.baseUrl, model: entry.model, key: setup.apiKey, limitField: entry.limitField },
    deps.fetch,
    AbortSignal.timeout(Math.min(tier.deadlineMs, left)),
    { retry: { backoffMs: tier.backoffMs }, omitTemperature: true },
  );
  if (posted.kind === "ok") return { kind: "ok", result: { v: 2, engine: "cloud", text: posted.text, usage: posted.usage } };
  return { kind: "failed", reason: relayReasonOf(posted), sent: true };
}

/** Walks the entries in order until one answers or a reason stops the list. */
async function walkEntries(
  entries: readonly LevelEntry[],
  setups: CloudSetups,
  request: NeutralRequest,
  tier: CloudLevelTier,
  deps: CloudLevelDeps,
  waitedForGate: boolean,
): Promise<CloudLevelRun> {
  const attempts: CloudTry[] = [];
  for (const entry of entries) {
    const setup = setups.setups.find((candidate) => candidate.id === entry.setupId);
    if (setup === undefined) return { kind: "failure", reason: "no_key", attempts };
    // Only the first send of a turn that waited must fit a full call; later entries get the budget left.
    const needsFullCall = waitedForGate && !attempts.some((attempt) => attempt.sent);
    const step = await tryEntry(entry, setup, request, tier, deps, needsFullCall);
    if (step.kind === "ok") {
      const first = attempts[0];
      const answeredBy: AnsweredBy = {
        setupName: setup.name,
        model: entry.model,
        at: deps.clock.now(),
        because: first === undefined ? null : { setupName: first.setupName, reason: first.reason },
      };
      return { kind: "ok", result: step.result, answeredBy, attempts };
    }
    attempts.push({ setupName: setup.name, model: entry.model, reason: step.reason, sent: step.sent });
    if (!PASS_ON_REASONS.includes(step.reason)) return { kind: "failure", reason: step.reason, attempts };
  }
  return { kind: "failure", reason: exhaustedReason(attempts), attempts };
}

/**
 * Tries the entries of one level in order. The answer is the first entry that answers; the attempts are the
 * tries that did not answer, in order. An empty list is no_key; a secret finding blocks before any request.
 */
export async function runCloudLevel(
  level: CloudLevel,
  request: NeutralRequest,
  setups: CloudSetups,
  tier: CloudLevelTier,
  deps: CloudLevelDeps,
): Promise<CloudLevelRun> {
  const guard = guardBlocks(request);
  if (guard !== null) return { kind: "secret_blocked", guard };
  const entries = setups.levels[level];
  if (entries.length === 0) return { kind: "failure", reason: "no_key", attempts: [] };
  // A turn that starts later on the clock than it was asked for waited for the gate.
  const queuedAt = deps.clock.now();
  const run = (): Promise<CloudLevelRun> =>
    walkEntries(entries, setups, request, tier, deps, deps.clock.now() > queuedAt);
  return deps.cloudGate ? deps.cloudGate(run) : run();
}
