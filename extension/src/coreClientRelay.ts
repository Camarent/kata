/**
 * Core client calls for the add-on relay: lease a model call of the signed-in user, then post its
 * answer or a failure reason. Each call goes through the CoreClient's one request path, so the
 * user's access token is the only credential sent.
 */

import { RELAY_ANSWER_BUDGET_MS } from "./config";
import type { CoreClient } from "./coreClient";
import { CLOUD_LEVELS, type CloudLevel } from "./cloudSetups";
import type { EngineName, NeutralRequest, NeutralResult } from "./neutral";
import { parseNeutralRequest } from "./neutral";
import type { Schemas } from "./generated/coreApi";
import type { FoundIn, SecretKind } from "./secretScan";

/** Fixed failure reason codes the add-on may post for a leased call. */
export type RelayFailureReason = Schemas["FailureReason"];

/** One tier attempt of a routed call: the tier name and the reason it failed. */
export type RelayAttempt = Schemas["Attempt"];

/**
 * One tier of a leased call's chain, as the add-on checks it. An absent or empty model means the
 * model of the user's stored key.
 */
export interface RelayRouteEntry {
  tier: string;
  engine: string;
  deadline_ms: number;
  model?: string;
}

/** The checked chain of a leased call: its entries, the cloud retry backoff and the level it serves. */
export interface RelayRoute {
  entries: readonly RelayRouteEntry[];
  cloud_retry_backoff_ms: number;
  level: CloudLevel;
}

/** The secret rule that blocked a call and where it was found. Carries no matched text and no offset. */
export interface SecretGuard {
  readonly rule: SecretKind;
  readonly foundIn: FoundIn;
}

/** One neutral model call leased from the core. leaseExpiresAt is echoed back to pin the answer to this lease. */
export interface RelayCall {
  id: number;
  leaseExpiresAt: string;
  request: NeutralRequest;
  /** The engine the request asks for; the add-on's engine chooser may still try the other one. */
  target: EngineName;
  /** The checked tier chain the core sent with the lease. Absent when the core sent none or it failed the check. */
  route?: RelayRoute;
}

/** The relay calls of one CoreClient. */
export interface RelayApi {
  /** Lease the oldest waiting call aimed at one of the targets; null when none waits. */
  takeNext(targets: readonly EngineName[]): Promise<RelayCall | null>;
  /** Post a neutral result of a leased call. Throws CoreHttpError (413) when the answer is over the core cap. */
  postResult(
    call: RelayCall,
    result: NeutralResult,
    attempts?: readonly RelayAttempt[],
  ): Promise<void>;
  /** Post a failure reason for a leased call; a secret_blocked failure also sends its guard rule and found_in. */
  postFailure(
    call: RelayCall,
    reason: RelayFailureReason,
    guard?: SecretGuard,
    attempts?: readonly RelayAttempt[],
  ): Promise<void>;
}

/** The core's answer to GET /relay/next, before it is checked. */
interface NextBody {
  id: unknown;
  lease_expires_at: unknown;
  request: unknown;
  route?: unknown;
}

/** Limits of a routed call, as the core enforces them. */
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;
const MAX_ROUTE_ENTRIES = 4;
const MAX_CLOUD_RETRY_BACKOFF_MS = 10000;

/** True when value has the NextResponse shape: an id, a lease string, a request string. */
function isNextBody(value: unknown): value is NextBody {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    "lease_expires_at" in value &&
    "request" in value
  );
}

/** Checks the id and the lease of a leased call at the trust boundary. Throws Error when either is unusable. */
function checkLease(body: NextBody): {
  id: number;
  leaseExpiresAt: string;
  request: unknown;
} {
  if (typeof body.id !== "number" || !Number.isInteger(body.id))
    throw new Error("relay call id is not an integer");
  if (typeof body.lease_expires_at !== "string")
    throw new Error("relay call has no lease expiry");
  return {
    id: body.id,
    leaseExpiresAt: body.lease_expires_at,
    request: body.request,
  };
}

/** True when value is an integer from min to max, both included. */
function isIntegerInRange(
  value: unknown,
  min: number,
  max: number,
): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
  );
}

/** True when value names one of the two engines the add-on runs. */
function isEngineName(value: unknown): value is EngineName {
  return value === "local" || value === "cloud";
}

/** True when value names no model (absent or empty) or a model id that matches the pattern. */
function isEntryModel(value: unknown): boolean {
  return (
    value === undefined ||
    value === "" ||
    (typeof value === "string" && MODEL_ID_PATTERN.test(value))
  );
}

/** True when value is one chain entry: a tier name, a known engine, an optional model and a deadline in range. */
function isRouteEntry(value: unknown): value is RelayRouteEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    "tier" in value &&
    typeof value.tier === "string" &&
    "engine" in value &&
    isEngineName(value.engine) &&
    (!("model" in value) || isEntryModel(value.model)) &&
    "deadline_ms" in value &&
    isIntegerInRange(value.deadline_ms, 1, RELAY_ANSWER_BUDGET_MS)
  );
}

/** True when value is one of the level names the setups carry. */
function isCloudLevel(value: unknown): value is CloudLevel {
  return CLOUD_LEVELS.some((level) => level === value);
}

/**
 * Checks the tier chain sent with a leased call. Returns undefined when the chain is absent or fails a
 * check: the call then runs on the legacy path without a route, it is not failed.
 */
function checkRoute(value: unknown): RelayRoute | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if (
    !("entries" in value) ||
    !("cloud_retry_backoff_ms" in value) ||
    !("level" in value)
  )
    return undefined;
  if (!isCloudLevel(value.level)) return undefined;
  const entries = value.entries;
  if (
    !Array.isArray(entries) ||
    entries.length < 1 ||
    entries.length > MAX_ROUTE_ENTRIES
  )
    return undefined;
  if (!entries.every(isRouteEntry)) return undefined;
  if (
    !isIntegerInRange(
      value.cloud_retry_backoff_ms,
      0,
      MAX_CLOUD_RETRY_BACKOFF_MS,
    )
  )
    return undefined;
  return {
    entries,
    cloud_retry_backoff_ms: value.cloud_retry_backoff_ms,
    level: value.level,
  };
}

/** Builds the relay calls on top of a client's request path. */
export function relayApi(client: CoreClient): RelayApi {
  const failCall = async (
    call: Pick<RelayCall, "id" | "leaseExpiresAt">,
    reason: RelayFailureReason,
    guard?: SecretGuard,
    attempts?: readonly RelayAttempt[],
  ): Promise<void> => {
    const body = {
      reason,
      ...(guard === undefined
        ? {}
        : { rule: guard.rule, found_in: guard.foundIn }),
      ...(attempts === undefined ? {} : { attempts: [...attempts] }),
    };
    await client.request("POST /relay/{job_id}/fail", {
      path: { job_id: call.id },
      query: { lease_expires_at: call.leaseExpiresAt },
      body,
    });
  };
  return {
    async takeNext(targets) {
      // One target query value per engine asked, plus format=2 so the core answers with the neutral request.
      // The core answers 204 when no call waits; the client then resolves undefined.
      const answer = await client.request("GET /relay/next", {
        query: { target: [...targets], format: 2 },
      });
      const body = answer;
      if (body === undefined) return null;
      if (!isNextBody(body)) throw new Error("relay next answer has no call");
      const { id, leaseExpiresAt, request } = checkLease(body);
      const neutral =
        typeof request === "string" ? parseNeutralRequest(request) : null;
      if (neutral === null) {
        // The lease is good but the call cannot be read: fail it back so the core does not wait for it.
        await failCall({ id, leaseExpiresAt }, "model_error");
        return null;
      }
      const route = checkRoute(body.route);
      return {
        id,
        leaseExpiresAt,
        request: neutral,
        target: neutral.target,
        ...(route === undefined ? {} : { route }),
      };
    },

    async postResult(call, result, attempts) {
      await client.request("POST /relay/{job_id}/result", {
        path: { job_id: call.id },
        query: { lease_expires_at: call.leaseExpiresAt },
        body: {
          result,
          ...(attempts === undefined ? {} : { attempts: [...attempts] }),
        },
      });
    },

    postFailure: failCall,
  };
}
