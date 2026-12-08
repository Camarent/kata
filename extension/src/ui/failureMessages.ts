import { FAILURE_PENDING_COPY } from "./strings";

/** Fixed outcome vocabulary of a provider in a failed job's detail (core failure.py). Free text is never accepted. */
export const FAILURE_OUTCOMES = [
  "not_configured",
  "class_not_allowed",
  "skipped",
  "no_vision",
  "timeout",
  "unreachable",
  "model_error",
  "no_cloud_key",
  "unavailable",
] as const;

export type FailureOutcome = (typeof FAILURE_OUTCOMES)[number];

/** One provider the worker passed over or that failed, with why. */
export interface ProviderOutcome {
  readonly provider: string;
  readonly outcome: FailureOutcome;
}

/** Three-part copy of one failure: what happened, the cause, and the next step. */
export interface FailureCopy {
  readonly happened: string;
  readonly cause: string;
  readonly next: string;
}

/** Banner message of a failure, and the copyable details it links to. */
export interface FailureMessage {
  readonly message: string;
  readonly details: string;
}

// The plain-text entry (succeededCount) is not a failure code, so only three-part copies are mapped.
const COPY_BY_CODE: ReadonlyMap<string, FailureCopy> = new Map(
  Object.entries<FailureCopy | string>(FAILURE_PENDING_COPY).filter(
    (entry): entry is [string, FailureCopy] => typeof entry[1] !== "string",
  ),
);

/** The cloud provider name the worker config uses, and the outcomes that mean no cloud key was set. */
const CLOUD_PROVIDER = "anthropic";
const NO_CLOUD_KEY_OUTCOMES: ReadonlyArray<FailureOutcome> = ["not_configured", "no_cloud_key"];

function noCloudKeySet(detail: readonly ProviderOutcome[]): boolean {
  return detail.some(
    (item) => item.provider === CLOUD_PROVIDER && NO_CLOUD_KEY_OUTCOMES.includes(item.outcome),
  );
}

/**
 * The per-provider outcomes of a stored failure that use the fixed vocabulary. An outcome outside the
 * vocabulary is dropped, so the copy never shows free text from the core.
 */
export function providerOutcomes(
  detail: readonly { readonly provider: string; readonly outcome: string }[],
): ProviderOutcome[] {
  return detail.flatMap((item) =>
    isFailureOutcome(item.outcome) ? [{ provider: item.provider, outcome: item.outcome }] : [],
  );
}

function isFailureOutcome(value: string): value is FailureOutcome {
  return FAILURE_OUTCOMES.some((known) => known === value);
}

/** Copyable text: the code on the first line, then one `provider: outcome` line per provider. */
function detailText(code: string, detail: readonly ProviderOutcome[]): string {
  const lines = [`code: ${code}`];
  for (const item of detail) lines.push(`${item.provider}: ${item.outcome}`);
  return lines.join("\n");
}

/**
 * Message and details of a failed job or request. An unknown code gets the unknown copy and one
 * console.warn with the code. The message never names a code or repeats the detail.
 */
export function failureMessage(
  code: string,
  detail: readonly ProviderOutcome[] = [],
): FailureMessage {
  let key = code;
  if (code === "relay_timeout" && noCloudKeySet(detail)) key = "relay_timeout_no_cloud_key";
  let copy = COPY_BY_CODE.get(key);
  if (copy === undefined) {
    console.warn("failureMessage: no copy for failure code", code);
    copy = FAILURE_PENDING_COPY.unknown;
  }
  return {
    message: [copy.happened, copy.cause, copy.next].join(" "),
    details: detailText(code, detail),
  };
}
