import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreAuthError, CoreHttpError, CoreOfflineError, CoreTimeoutError, CoreUnreachableError } from "../src/coreClientErrors";
import { failureMessage } from "../src/ui/failureMessages";
import { studyMessage, userMessage } from "../src/ui/userMessage";

const SECRET = "secret internal detail";

/** A named error, as the browser or the client builds it. */
function named(name: string, message = SECRET): Error {
  return Object.assign(new Error(message), { name });
}

/** Each client error and the failure-table key its copy comes from. One row per key. */
const ROWS: [string, unknown, string][] = [
  ["offline TypeError", new TypeError(SECRET), "network"],
  ["fetch failure message", new Error("Failed to fetch"), "network"],
  ["core unreachable probe", new CoreUnreachableError(), "network"],
  ["core offline", new CoreOfflineError(), "network"],
  ["timeout by name", named("TimeoutError"), "network"],
  ["abort by name", named("AbortError"), "network"],
  ["core timeout", new CoreTimeoutError(), "network"],
  ["auth error class", new CoreAuthError(), "http_401"],
  ["auth error by name", named("AuthError"), "http_401"],
  ["HTTP 401 status", new CoreHttpError(401), "http_401"],
  ["HTTP 403 status", new CoreHttpError(403), "http_403"],
  ["HTTP 404 status", new CoreHttpError(404), "http_404"],
  ["HTTP 500 status", new CoreHttpError(500), "http_5xx"],
  ["HTTP 503 status", new CoreHttpError(503), "http_5xx"],
  ["401 in message", new Error("request failed with 401"), "http_401"],
  ["403 in message", new Error("request failed with 403"), "http_403"],
  ["permission refused", new Error("Permission to read this site was refused"), "permission_refused"],
];

describe("userMessage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(ROWS)("maps %s to the %s copy of the failure table", (_label, err, code) => {
    expect(userMessage(err)).toBe(failureMessage(code).message);
  });

  it("returns a string and never the error's own message", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const [, err] of ROWS) {
      expect(userMessage(err)).not.toContain(SECRET);
    }
    expect(userMessage(new Error(SECRET))).not.toContain(SECRET);
    warn.mockRestore();
  });

  it("returns the unknown copy for an unmapped error and warns once with the error name", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const text = userMessage(new Error(SECRET));
    expect(text).toBe(failureMessage("unknown").message);
    expect(text.startsWith("Scan failed")).toBe(true);
    expect(text).toContain("details");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]).toEqual(["userMessage: no copy for error", "Error"]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SECRET);
  });

  it("warns with the typeof for a non-Error value and still returns the unknown copy", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(userMessage("plain")).toBe(failureMessage("unknown").message);
    expect(warn.mock.calls[0]).toEqual(["userMessage: no copy for error", "string"]);
  });

  it("does not map an HTTP 412 conflict to a row, so it gets the unknown copy", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(userMessage(new CoreHttpError(412))).toBe(failureMessage("unknown").message);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("studyMessage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const KEPT: [string, unknown, string][] = [
    ["offline TypeError", new TypeError(SECRET), "network"],
    ["core unreachable", new CoreUnreachableError(), "network"],
    ["core timeout", new CoreTimeoutError(), "network"],
    ["auth error class", new CoreAuthError(), "http_401"],
    ["HTTP 500 status", new CoreHttpError(500), "http_5xx"],
    ["HTTP 503 status", new CoreHttpError(503), "http_5xx"],
  ];

  it.each(KEPT)("keeps the present copy for a known cause: %s", (_label, err, code) => {
    expect(studyMessage(err)).toBe(failureMessage(code).message);
  });

  const OTHER: [string, unknown][] = [
    ["HTTP 403 status", new CoreHttpError(403)],
    ["HTTP 404 status", new CoreHttpError(404)],
    ["permission refused", new Error("Permission to read this site was refused")],
    ["unmapped error", new Error(SECRET)],
    ["plain string", "plain"],
  ];

  it.each(OTHER)("gives the study text, with no scan and no details, for %s", (_label, err) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const text = studyMessage(err);
    expect(text).not.toMatch(/scan/i);
    expect(text).not.toMatch(/details/i);
    expect(text).not.toContain(SECRET);
    expect(text).not.toBe(failureMessage("unknown").message);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
