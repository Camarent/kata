import {
  CoreAuthError,
  CoreHttpError,
  CoreOfflineError,
  CoreTimeoutError,
  CoreUnreachableError,
} from "../coreClientErrors";
import { failureMessage } from "./failureMessages";

/** Failure code of an error with no mapped copy: the unknown row of FAILURE_PENDING_COPY. */
const UNKNOWN_FAILURE_CODE = "unknown";

/** The one home of the offline rule: a network TypeError, or an Error whose message says the core is unreachable. */
export function isOfflineError(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  return err instanceof Error && /failed to fetch|core is unreachable/i.test(err.message);
}

/** The one home of the timeout rule: a TimeoutError or AbortError by name. */
export function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

/** Failure code of an HTTP status from the core, or undefined when the table has no row for it. */
function httpStatusCode(status: number): string | undefined {
  if (status === 401) return "http_401";
  if (status === 403) return "http_403";
  if (status === 404) return "http_404";
  if (status >= 500 && status <= 599) return "http_5xx";
  return undefined;
}

/** Failure code of a caught error, or undefined when no row of the table fits it. */
function failureCodeOf(err: unknown): string | undefined {
  if (isOfflineError(err) || isTimeoutError(err)) return "network";
  if (err instanceof CoreOfflineError || err instanceof CoreUnreachableError) return "network";
  if (err instanceof CoreTimeoutError) return "network";
  if (err instanceof CoreAuthError || (err instanceof Error && err.name === "AuthError")) return "http_401";
  if (err instanceof CoreHttpError) return httpStatusCode(err.status);
  if (err instanceof Error && /permission.*refused/i.test(err.message)) return "permission_refused";
  const statusInMessage = err instanceof Error ? /\b(401|403)\b/.exec(err.message) : null;
  if (statusInMessage !== null) return httpStatusCode(Number(statusInMessage[1]));
  return undefined;
}

/** Name of a caught error for the console warning; never its message, which can carry internal detail. */
function errorName(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}

/** Maps a caught error to fixed user copy from the failure table; never returns the error's own message. */
export function userMessage(err: unknown): string {
  const code = failureCodeOf(err);
  if (code !== undefined) return failureMessage(code).message;
  console.warn("userMessage: no copy for error", errorName(err));
  return failureMessage(UNKNOWN_FAILURE_CODE).message;
}

/** The study failure codes that keep their own copy: offline, signed out and server error. */
const STUDY_KEPT_CODES: ReadonlySet<string> = new Set(["network", "http_401", "http_5xx"]);

/** Study text for any other error: it names no scan and promises no details. */
const STUDY_OTHER_TEXT = "The study request did not finish. Try again in a few minutes.";

/** Maps a caught error of a study call to user copy: a known cause keeps its copy, anything else gets the study text. */
export function studyMessage(err: unknown): string {
  const code = failureCodeOf(err);
  if (code !== undefined && STUDY_KEPT_CODES.has(code)) return failureMessage(code).message;
  console.warn("studyMessage: no study copy for error", errorName(err));
  return STUDY_OTHER_TEXT;
}
