import { EXAM_MODE_COPY, FAILURE_PENDING_COPY, PROVIDER_REASON_COPY, SCAN_STATUS_COPY, TEXT_CLOUD_KEY } from "./strings";
import { isFoundIn, isSecretKind, scanSecrets, type FoundIn, type SecretKind } from "../secretScan";
import type { EngineMissing } from "../engineStatus";
import { FAILURE_OUTCOMES, isFailureOutcome, type FailureOutcome } from "../failureOutcomes";
import type { PageRefusal } from "../messages";

/**
 * The outcome vocabulary this file renders, quoted one by one. A new core outcome fails the compile check
 * ALL_CORE_OUTCOMES_LISTED in failureOutcomes.ts until it is listed there: "not_configured", "class_not_allowed", "skipped", "no_vision", "timeout",
 * "unreachable", "model_error", "parse_error", "no_cloud_key", "unavailable", "no_engine",
 * "secret_blocked", "no_credit", "key_rejected", "model_not_found", "too_large", "offline",
 * "permission_missing".
 */
export { FAILURE_OUTCOMES, isFailureOutcome } from "../failureOutcomes";
export type { FailureOutcome } from "../failureOutcomes";

/**
 * One provider the worker passed over or that failed, with why. rule and found_in are set only for a
 * secret block, and only with values from the secret-scan vocabularies. message is the parser's short
 * note for a parse_error, shown after the copy of the failure code.
 */
export interface ProviderOutcome {
  readonly provider: string;
  readonly outcome: FailureOutcome;
  readonly rule?: SecretKind;
  readonly found_in?: FoundIn;
  readonly message?: string;
}

/** A button the banner can show under the message. Each value names the Settings page it opens. */
export type FailureAction = "cloudKey" | "connection" | "models";

/** Three-part copy of one failure: what happened, the cause, and the next step. action is set when the next step is in Settings. */
interface FailureCopy {
  readonly happened: string;
  readonly cause: string;
  readonly next: string;
  readonly action?: FailureAction;
}

/**
 * One entry of FAILURE_PENDING_COPY before it is normalised: a plain placeholder line, a line that opens
 * Settings, or the three-part copy.
 */
type CopyEntry = string | { readonly line: string; readonly action: FailureAction } | FailureCopy;

/**
 * Banner message of a failure, and the copyable details it links to. action is set only when the next
 * step is in Settings; a failure with no such step has no action.
 */
export interface FailureMessage {
  readonly message: string;
  readonly details: string;
  readonly action?: FailureAction;
}

/** The plain-text entry that is not a failure code: skipped when the copy map is built. */
const NON_CODE_ENTRY = "succeededCount";

/**
 * Copy of each failure code. A code whose entry is one plain placeholder line has no cause or next
 * part; its message is that line alone.
 */
const EXAM_MODE_ENTRY: [string, FailureCopy] = ["exam_mode", EXAM_MODE_COPY];
const COPY_BY_CODE: ReadonlyMap<string, FailureCopy> = new Map<string, FailureCopy>([
  ...Object.entries<CopyEntry>(FAILURE_PENDING_COPY)
    .filter((entry) => entry[0] !== NON_CODE_ENTRY)
    .map(([code, copy]): [string, FailureCopy] => [code, copyOf(copy)]),
  ...Object.entries<FailureCopy>(PROVIDER_REASON_COPY),
  EXAM_MODE_ENTRY,
]);

/** Why a page cannot be scanned, one copy per refusal. Wording pending owner approval. */
const REFUSAL_COPY: Record<PageRefusal, string> = {
  browser_page: "This is not a web page. Browser pages, PDFs and files cannot be scanned: open a web page or reload this one.",
  pdf: "This page is a PDF, and PDFs cannot be scanned.",
  error_page: "This page returned an error, so it cannot be scanned.",
  near_empty: "This page has too little text to scan.",
};

/** The refusal codes, kept in step with REFUSAL_COPY by the Record type above. */
const PAGE_REFUSALS = ["browser_page", "pdf", "error_page", "near_empty"] as const satisfies readonly PageRefusal[];

/** True when the code is a page refusal: its copy is the refusal text. */
export function isPageRefusal(code: string): code is PageRefusal {
  return PAGE_REFUSALS.some((refusal) => refusal === code);
}

/** The text that says why a page was refused: its own copy for each refusal. */
export function refusalText(refusal: PageRefusal): string {
  return REFUSAL_COPY[refusal];
}

/** Parts a scan left out, each with its own line: secret-filtered blocks, unreadable answer lines, parts the classifier never saw and parts it did not pick. */
export type LeftOutKind = "secretBlocks" | "badLines" | "unseen" | "notPicked";

/** Line of each left-out kind; `{count}` takes the count. Wording pending owner approval. */
const LEFT_OUT_COPY: Record<LeftOutKind, string> = {
  secretBlocks: "Left out, may hold a password or key: {count}",
  badLines: "Answer lines that could not be read: {count}",
  unseen: "Not seen by the classifier, not scanned: {count}",
  notPicked: "Not picked by the classifier: {count}",
};

/** The line that says how many parts of one kind a scan left out. */
export function leftOutText(kind: LeftOutKind, count: number): string {
  return LEFT_OUT_COPY[kind].replace("{count}", String(count));
}

/** True when the failure code has its own copy; a code without one falls to the unknown copy. */
export function hasFailureCopy(code: string): boolean {
  return COPY_BY_CODE.has(code) || isPageRefusal(code);
}

/** A placeholder line is the whole message: it has no cause or next part. */
function copyOf(entry: CopyEntry): FailureCopy {
  if (typeof entry === "string") return { happened: entry, cause: "", next: "" };
  if ("line" in entry) return { happened: entry.line, cause: "", next: "", action: entry.action };
  return entry;
}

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
  detail: readonly {
    readonly provider: string;
    readonly outcome: string;
    readonly rule?: string | null;
    readonly found_in?: string | null;
    readonly message?: string | null;
  }[],
): ProviderOutcome[] {
  return detail.flatMap((item) => {
    if (!isFailureOutcome(item.outcome)) return [];
    return [
      {
        provider: item.provider,
        outcome: item.outcome,
        ...(isSecretKind(item.rule) ? { rule: item.rule } : {}),
        ...(isFoundIn(item.found_in) ? { found_in: item.found_in } : {}),
        ...(typeof item.message === "string" ? { message: item.message } : {}),
      },
    ];
  });
}

/** The error of a failed scan that carries no code: its class name and its message. */
export interface FailureError {
  readonly name: string;
  readonly message: string;
}

/** Longest error name the copyable text shows; a longer name is cut to this length. */
const ERROR_NAME_LIMIT = 80;

/** Start of the copyable text that replaces a message holding a secret; the secret kind follows it. */
const WITHHELD_PREFIX = "[withheld: contains ";

/**
 * Copyable line of a failed scan's error: `<name>: <message>`. The message is withheld when the secret
 * scan finds a secret in it; the name is not scanned, only cut to ERROR_NAME_LIMIT characters.
 */
export function errorDetailLine(error: FailureError): string {
  const found = scanSecrets(error.message);
  const message = found.length > 0 ? `${WITHHELD_PREFIX}${found[0].kind}]` : error.message;
  return `${error.name.slice(0, ERROR_NAME_LIMIT)}: ${message}`;
}

/** Where a secret was found, as the copyable text names it. */
const FOUND_IN_PLACE: Record<FoundIn, string> = {
  system: " in the instructions",
  user: " in the page text",
};

/**
 * Copyable text: the Error code label and the code on the first line, then one `provider: outcome` line
 * per provider, and a `blocked by rule` line after a provider blocked by a secret rule with a known
 * place. A rule with no place gets no line.
 */
function detailText(code: string, detail: readonly ProviderOutcome[]): string {
  const lines = [`${SCAN_STATUS_COPY.errorCodeLabel}: ${code}`];
  for (const item of detail) {
    lines.push(`${item.provider}: ${item.outcome}`);
    if (item.rule !== undefined && item.found_in !== undefined) {
      lines.push(`blocked by rule ${item.rule}${FOUND_IN_PLACE[item.found_in]}`);
    }
  }
  return lines.join("\n");
}

/**
 * Message and details of a failed job or request. An unknown code gets the unknown copy and one
 * console.warn with the code. The message never names a code or repeats the detail.
 */
export function failureMessage(
  code: string,
  detail: readonly ProviderOutcome[] = [],
  missing: EngineMissing | null = null,
): FailureMessage {
  // An image request with no cloud key: the local engine was skipped for the images, so name that cause.
  if (code === "no_engine" && missing === "images") {
    return {
      message: TEXT_CLOUD_KEY.engineMissingImages,
      details: detailText(code, detail),
      action: "cloudKey",
    };
  }
  // A refused page: its own copy names the refusal; no provider line applies to it.
  if (isPageRefusal(code)) return { message: refusalText(code), details: detailText(code, detail) };
  let key = code;
  if (code === "relay_timeout" && noCloudKeySet(detail)) key = "relay_timeout_no_cloud_key";
  let copy = COPY_BY_CODE.get(key);
  if (copy === undefined) {
    console.warn("failureMessage: no copy for failure code", code);
    copy = copyOf(FAILURE_PENDING_COPY.unknown);
  }
  const detailMessage = detail.find((item) => item.message !== undefined)?.message;
  const parts = [copy.happened, copy.cause, copy.next, detailMessage ?? ""];
  const action = copy.action;
  return {
    message: parts.filter((part) => part !== "").join(" "),
    details: detailText(code, detail),
    ...(action !== undefined ? { action } : {}),
  };
}
