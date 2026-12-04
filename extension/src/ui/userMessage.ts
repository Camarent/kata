import { TEXT_ERRORS } from "./strings";

/** The one home of the offline rule: a network TypeError, or an Error whose message says the core is unreachable. */
export function isOfflineError(err: unknown): boolean {
  if (err instanceof TypeError) return true;
  return err instanceof Error && /failed to fetch|core is unreachable/i.test(err.message);
}

/** The one home of the timeout rule: a TimeoutError or AbortError by name. */
export function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

/** Maps a caught error to fixed user copy by class; never returns the error's own message. */
export function userMessage(err: unknown): string {
  if (isOfflineError(err)) {
    return TEXT_ERRORS.offline;
  }
  if (isTimeoutError(err)) {
    return TEXT_ERRORS.timeout;
  }
  if (err instanceof Error && (err.name === "AuthError" || /\b(401|403)\b/.test(err.message))) {
    return TEXT_ERRORS.auth;
  }
  return TEXT_ERRORS.other;
}
