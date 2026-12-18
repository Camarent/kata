/**
 * Core client calls for the local model host: queue its jobs and read their result.
 * Each call goes through the CoreClient's one request path (auth, timeout, error mapping).
 */

import type {
  CoreClient,
  ModelhostEngine,
  ModelhostFailure,
  ModelhostFailureDetail,
  ModelhostOutput,
} from "./coreClient";
import { isFailureOutcome } from "./failureOutcomes";
import { isFoundIn, isSecretKind } from "./secretScan";

/** A detail entry as the core sent it: rule and found_in are untrusted until checked. */
interface RawFailureDetail {
  readonly provider: string;
  readonly outcome: string;
  readonly rule?: unknown;
  readonly found_in?: unknown;
  readonly message?: unknown;
}

const isFailureDetail = (entry: unknown): entry is RawFailureDetail =>
  typeof entry === "object" &&
  entry !== null &&
  "provider" in entry &&
  typeof entry.provider === "string" &&
  "outcome" in entry &&
  typeof entry.outcome === "string";

/** Keeps outcome, rule and found_in only when each is in its fixed vocabulary; an unknown outcome drops the entry. */
function checkedFailureDetail(entry: RawFailureDetail): ModelhostFailureDetail | null {
  const { outcome } = entry;
  if (!isFailureOutcome(outcome)) return null;
  const detail: ModelhostFailureDetail = {
    provider: entry.provider,
    outcome,
  };
  if (isSecretKind(entry.rule)) detail.rule = entry.rule;
  if (isFoundIn(entry.found_in)) detail.found_in = entry.found_in;
  if (typeof entry.message === "string") detail.message = entry.message;
  return detail;
}

/** Reads a failed job's `detail` list; entries without a string provider or a known outcome are dropped. */
export function readFailureDetail(raw: unknown): ModelhostFailureDetail[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(isFailureDetail)
    .map(checkedFailureDetail)
    .filter((detail): detail is ModelhostFailureDetail => detail !== null);
}

/** The model host calls of one CoreClient. Each `modelhost*` queue call returns the job id. */
export interface ModelhostApi {
  modelhostUp(): Promise<number>;
  modelhostUse(engine: ModelhostEngine): Promise<number>;
  modelhostMeasure(): Promise<number>;
  modelhostStatus(): Promise<number>;
  modelhostResult(id: number): Promise<ModelhostOutput | ModelhostFailure | "pending">;
}

/** Builds the model host calls on top of a client's request path. */
export function modelhostApi(client: CoreClient): ModelhostApi {
  /** Queue a modelhost job of `kind` with a JSON `payload`; returns the job id. Throws CoreHttpError (422) when refused. */
  const queue = async (kind: string, payload: string): Promise<number> => {
    const res = await client.request("POST /jobs", { body: { payload, kind } });
    return res.id;
  };
  return {
    /** Queue `modelhost.up` (start the local model host). */
    modelhostUp: () => queue("modelhost.up", "{}"),

    /** Queue `modelhost.use` (choose the engine). */
    modelhostUse: (engine) => queue("modelhost.use", JSON.stringify({ engine })),

    /** Queue `modelhost.measure` (measure the local model). */
    modelhostMeasure: () => queue("modelhost.measure", "{}"),

    /** Queue `modelhost.status` (read the local model host state). */
    modelhostStatus: () => queue("modelhost.status", "{}"),

    /**
     * One check of a modelhost job: its output when done, "pending" while it has none yet, or the
     * failure code the core stored when it failed. The caller polls.
     */
    async modelhostResult(id) {
      const status = await client.jobStatus(id);
      if (status.status === "failed") {
        const code = status.output?.error;
        return {
          failed: true,
          reason: typeof code === "string" ? code : null,
          detail: readFailureDetail(status.output?.detail),
        };
      }
      if (status.status !== "done" || !status.output) return "pending";
      return status.output as unknown as ModelhostOutput;
    },
  };
}
