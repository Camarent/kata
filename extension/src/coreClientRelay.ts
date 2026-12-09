/**
 * Core client calls for the add-on relay: lease a model call of the signed-in user, then post its
 * answer or a failure reason. Each call goes through the CoreClient's one request path, so the
 * user's access token is the only credential sent.
 */

import type { CoreClient } from "./coreClient";
import type { EngineName, NeutralRequest, NeutralResult } from "./neutral";
import { parseNeutralRequest } from "./neutral";

/** Fixed failure reason codes the add-on may post for a leased call. */
export type RelayFailureReason =
  | "model_error"
  | "model_rejected"
  | "timeout"
  | "refused"
  | "no_key"
  | "auth"
  | "no_engine"
  | "secret_blocked";

/** One neutral model call leased from the core. leaseExpiresAt is echoed back to pin the answer to this lease. */
export interface RelayCall {
  id: number;
  leaseExpiresAt: string;
  request: NeutralRequest;
  /** The engine the request asks for; the add-on's engine chooser may still try the other one. */
  target: EngineName;
}

/** The relay calls of one CoreClient. */
export interface RelayApi {
  /** Lease the oldest waiting call aimed at one of the targets; null when none waits. */
  takeNext(targets: readonly EngineName[]): Promise<RelayCall | null>;
  /** Post a neutral result of a leased call. Throws CoreHttpError (413) when the answer is over the core cap. */
  postResult(call: RelayCall, result: NeutralResult): Promise<void>;
  /** Post a failure reason for a leased call. */
  postFailure(call: RelayCall, reason: RelayFailureReason): Promise<void>;
}

/** The core's answer to GET /relay/next, before it is checked. */
interface NextBody {
  id: unknown;
  lease_expires_at: unknown;
  request: unknown;
}

/** True when value has the NextResponse shape: an id, a lease string, a request string. */
function isNextBody(value: unknown): value is NextBody {
  return typeof value === "object" && value !== null && "id" in value && "lease_expires_at" in value && "request" in value;
}

/** Checks the leased call at the trust boundary. Throws Error when the core sent a malformed call. */
function toRelayCall(body: NextBody): RelayCall {
  if (typeof body.id !== "number" || !Number.isInteger(body.id)) throw new Error("relay call id is not an integer");
  if (typeof body.lease_expires_at !== "string") throw new Error("relay call has no lease expiry");
  if (typeof body.request !== "string") throw new Error("relay call request is not a string");
  const neutral = parseNeutralRequest(body.request);
  if (neutral === null) throw new Error("relay call request is not a neutral request");
  return { id: body.id, leaseExpiresAt: body.lease_expires_at, request: neutral, target: neutral.target };
}

/** Builds the relay calls on top of a client's request path. */
export function relayApi(client: CoreClient): RelayApi {
  /** The lease query every result or failure call sends, so the core can refuse a call on a re-leased job. */
  const leaseQuery = (call: Pick<RelayCall, "leaseExpiresAt">): string => `?${new URLSearchParams({ lease_expires_at: call.leaseExpiresAt })}`;
  return {
    async takeNext(targets) {
      // One target query value per engine asked, plus format=2 so the core answers with the neutral request.
      const query = new URLSearchParams();
      for (const target of targets) query.append("target", target);
      query.append("format", "2");
      // The core answers 204 when no call waits; the client then resolves undefined.
      const body = await client.request<unknown>("GET", `/relay/next?${query}`);
      if (body === undefined) return null;
      if (!isNextBody(body)) throw new Error("relay next answer has no call");
      return toRelayCall(body);
    },

    async postResult(call, result) {
      await client.request("POST", `/relay/${call.id}/result${leaseQuery(call)}`, { result });
    },

    async postFailure(call, reason) {
      await client.request("POST", `/relay/${call.id}/fail${leaseQuery(call)}`, { reason });
    },
  };
}
