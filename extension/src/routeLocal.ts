/**
 * One local entry of a leased call's chain: skipped (not usable), answered, or failed with a reason. The local
 * server is probed before the call, and a dropped call is retried once after a fresh probe.
 */

import { adaptersByKind, type AdapterOutcome } from "./cloudAdapters";
import { RELAY_ANSWER_BUDGET_MS, REQUEST_TIMEOUT_MS } from "./config";
import type { EngineCache, EngineClock } from "./engine";
import type {
  RelayFailureReason,
  RelayRouteEntry,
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
import type { NeutralRequest, NeutralResult } from "./neutral";
import type { ModelFallback } from "./engineStatus";
import { CLOUD_ONLY_LEVEL, modelForClass } from "./modelLevels";
import { resolveLocalModel } from "./relayModel";

/** How long a local probe answer is reused before the server is probed again. */
const PROBE_CACHE_MS = 30000;
/** HTTP status a local server answers when it is busy. */
const LOCAL_BUSY_STATUS = 503;

type AdapterFailure = Extract<AdapterOutcome, { kind: "failure" }>;

/** Everything a local entry reaches outside itself. The caller builds each one; there is no default. */
export interface LocalDeps {
  fetch: typeof fetch;
  permissions: Pick<HostPermissionsApi, "contains">;
  clock: EngineClock;
  cache: EngineCache;
  settings: LocalModelSettings;
  /** Clock reading when the relay call was leased; the answer budget counts from it. */
  startedAt: number;
}

/** Why a local entry did not run. */
export type SkipCause = "permission" | "images" | "cloud_only";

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
  deps: LocalDeps,
): number | null {
  const left = deps.startedAt + RELAY_ANSWER_BUDGET_MS - deps.clock.now();
  if (left <= 0) return null;
  return Math.min(entry.deadline_ms, left);
}

/** True when the local server's model list has an id. A usable answer is reused for PROBE_CACHE_MS. */
async function localUsable(deps: LocalDeps): Promise<boolean> {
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
  deps: LocalDeps,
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

/** Runs one local entry: its engine answers here, or the step says why it did not. */
export async function runLocal(
  entry: RelayRouteEntry,
  request: NeutralRequest,
  deps: LocalDeps,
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
