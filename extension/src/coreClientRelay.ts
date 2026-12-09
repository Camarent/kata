/**
 * Core client calls for the add-on relay: lease a model call of the signed-in user, then post its
 * answer or a failure reason. Each call goes through the CoreClient's one request path, so the
 * user's access token is the only credential sent.
 */

import type { CoreClient } from "./coreClient";
import type { EngineName, NeutralRequest, NeutralResult } from "./neutral";
import { parseNeutralRequest } from "./neutral";

/** The two relay kinds the core queues: a local model chat call and a cloud call through the user's key. */
export type RelayKind = "relay.chat" | "relay.cloud";

/** One model call leased from the core. leaseExpiresAt is echoed back to pin the answer to this lease. */
export interface RelayCall {
  id: number;
  leaseExpiresAt: string;
  request: string;
  kind: RelayKind;
}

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

/** A leased call of contract v2: the request is parsed, and target is the engine the request asks for. */
export interface RelayCallV2 {
  id: number;
  leaseExpiresAt: string;
  request: NeutralRequest;
  target: EngineName;
}

/** The relay calls of one CoreClient. */
export interface RelayApi {
  /** Lease the oldest waiting call of the given kinds; null when none waits. */
  takeNext(kinds: readonly RelayKind[]): Promise<RelayCall | null>;
  /** Post the raw answer of a leased call. Throws CoreHttpError (413) when the answer is over the core cap. */
  postResult(call: RelayCall, answer: string): Promise<void>;
  /** Post a failure reason for a leased call. */
  postFailure(call: RelayCall, reason: RelayFailureReason): Promise<void>;
  /** Lease the oldest waiting contract v2 call aimed at one of the targets; null when none waits. */
  takeNextV2(targets: readonly EngineName[]): Promise<RelayCallV2 | null>;
  /** Post a neutral result of a leased call. */
  postResultV2(call: RelayCallV2, result: NeutralResult): Promise<void>;
}

/** The core's answer to GET /relay/next, before it is checked. */
interface NextBody {
  id: unknown;
  lease_expires_at: unknown;
  request: unknown;
  kind?: unknown;
}

/** True when value has the NextResponse shape: an integer id, a lease string, a request string. */
function isNextBody(value: unknown): value is NextBody {
  return typeof value === "object" && value !== null && "id" in value && "lease_expires_at" in value && "request" in value;
}

/** The kind of a leased call; a missing kind in the answer is relay.chat. Throws Error on an unknown kind. */
function toRelayKind(kind: unknown): RelayKind {
  if (kind === undefined || kind === "relay.chat") return "relay.chat";
  if (kind === "relay.cloud") return "relay.cloud";
  throw new Error("relay call kind is not a relay kind");
}

/** Checks the leased call at the trust boundary. Throws Error when the core sent a malformed call. */
function toRelayCall(body: NextBody): RelayCall {
  if (typeof body.id !== "number" || !Number.isInteger(body.id)) throw new Error("relay call id is not an integer");
  if (typeof body.lease_expires_at !== "string") throw new Error("relay call has no lease expiry");
  if (typeof body.request !== "string") throw new Error("relay call request is not a string");
  return { id: body.id, leaseExpiresAt: body.lease_expires_at, request: body.request, kind: toRelayKind(body.kind) };
}

/** Builds the relay calls on top of a client's request path. */
export function relayApi(client: CoreClient): RelayApi {
  /** The lease query every result or failure call sends, so the core can refuse a call on a re-leased job. */
  const leaseQuery = (call: Pick<RelayCall, "leaseExpiresAt">): string => `?${new URLSearchParams({ lease_expires_at: call.leaseExpiresAt })}`;
  return {
    async takeNext(kinds) {
      // One kind query value per kind asked: the core records a poll for each, so presence is per kind.
      const query = new URLSearchParams();
      for (const kind of kinds) query.append("kind", kind);
      // The core answers 204 when no call waits; the client then resolves undefined.
      const body = await client.request<unknown>("GET", `/relay/next?${query}`);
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

    async takeNextV2(targets) {
      // One target query value per engine asked, plus format=2 so the core answers with the neutral request.
      const query = new URLSearchParams();
      for (const target of targets) query.append("target", target);
      query.append("format", "2");
      // The core answers 204 when no call waits; the client then resolves undefined.
      const body = await client.request<unknown>("GET", `/relay/next?${query}`);
      if (body === undefined) return null;
      if (!isNextBody(body)) throw new Error("relay next answer has no call");
      const call = toRelayCall(body);
      const neutral = parseNeutralRequest(call.request);
      if (neutral === null) throw new Error("relay call request is not a neutral request");
      return { id: call.id, leaseExpiresAt: call.leaseExpiresAt, request: neutral, target: neutral.target };
    },

    async postResultV2(call, result) {
      await client.request("POST", `/relay/${call.id}/result${leaseQuery(call)}`, { result });
    },
  };
}
