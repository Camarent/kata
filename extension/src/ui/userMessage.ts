import { TEXT_ERRORS } from "./strings";

/** Maps a caught error to fixed user copy by class; never returns the error's own message. */
export function userMessage(err: unknown): string {
  if (err instanceof TypeError || (err instanceof Error && /failed to fetch/i.test(err.message))) {
    return TEXT_ERRORS.offline;
  }
  if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
    return TEXT_ERRORS.timeout;
  }
  if (err instanceof Error && (err.name === "AuthError" || /\b(401|403)\b/.test(err.message))) {
    return TEXT_ERRORS.auth;
  }
  return TEXT_ERRORS.other;
}
