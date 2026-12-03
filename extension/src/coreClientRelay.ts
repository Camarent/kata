/**
 * Core client calls for the add-on relay: lease a model call of the signed-in user, then post its
 * answer or a failure reason. Each call goes through the CoreClient's one request path, so the
 * user's access token is the only credential sent.
 */

import type { CoreClient } from "./coreClient";

/** One model call leased from the core. leaseExpiresAt is echoed back to pin the answer to this lease. */
export interface RelayCall {
  id: number;
  leaseExpiresAt: string;
  request: string;
}

/** Fixed failure reason codes the add-on may post for a leased call. */
export type RelayFailureReason = "model_error" | "timeout" | "refused";

/** The relay calls of one CoreClient. */
export interface RelayApi {
  /** Lease the oldest waiting call of the user; null when none waits. */
  takeNext(): Promise<RelayCall | null>;
  /** Post the raw answer of a leased call. Throws CoreHttpError (413) when the answer is over the core cap. */
  postResult(call: RelayCall, answer: string): Promise<void>;
  /** Post a failure reason for a leased call. */
  postFailure(call: RelayCall, reason: RelayFailureReason): Promise<void>;
}

/** The core's answer to GET /relay/next, before it is checked. */
interface NextBody {
  id: unknown;
  lease_expires_at: unknown;
  request: unknown;
}

/** True when value has the NextResponse shape: an integer id, a lease string, a request string. */
function isNextBody(value: unknown): value is NextBody {
  return typeof value === "object" && value !== null && "id" in value && "lease_expires_at" in value && "request" in value;
}

/** Checks the leased call at the trust boundary. Throws Error when the core sent a malformed call. */
function toRelayCall(body: NextBody): RelayCall {
  if (typeof body.id !== "number" || !Number.isInteger(body.id)) throw new Error("relay call id is not an integer");
  if (typeof body.lease_expires_at !== "string") throw new Error("relay call has no lease expiry");
  if (typeof body.request !== "string") throw new Error("relay call request is not a string");
  return { id: body.id, leaseExpiresAt: body.lease_expires_at, request: body.request };
}

/** Builds the relay calls on top of a client's request path. */
export function relayApi(client: CoreClient): RelayApi {
  /** The lease query every result or failure call sends, so the core can refuse a call on a re-leased job. */
  const leaseQuery = (call: RelayCall): string => `?${new URLSearchParams({ lease_expires_at: call.leaseExpiresAt })}`;
  return {
    async takeNext() {
      // The core answers 204 when no call waits; the client then resolves undefined.
      const body = await client.request<unknown>("GET", "/relay/next");
      if (body === undefined) return null;
      if (!isNextBody(body)) throw new Error("relay next answer has no call");
      return toRelayCall(body);
    },

    async postResult(call, answer) {
      await client.request("POST", `/relay/${call.id}/result${leaseQuery(call)}`, { answer });
    },

    async postFailure(call, reason) {
      await client.request("POST", `/relay/${call.id}/fail${leaseQuery(call)}`, { reason });
    },
  };
}
