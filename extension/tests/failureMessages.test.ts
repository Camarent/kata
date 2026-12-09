import { afterEach, describe, expect, it, vi } from "vitest";
import {
  failureMessage,
  isFailureOutcome,
  type ProviderOutcome,
} from "../src/ui/failureMessages";
import { FAILURE_PENDING_COPY } from "../src/ui/strings";

/** Every failure code the table must cover: server codes and client errors. */
const CODES = [
  "relay_offline",
  "relay_timeout",
  "model_error",
  "provider_unavailable",
  "no_cloud_key",
  "permission_refused",
  "probe_failed",
  "bad_key",
  "network",
  "http_401",
  "http_403",
  "http_404",
  "http_5xx",
  "unknown",
  "no_engine",
  "secret_blocked",
] as const;

/** The joined text of a table entry, as failureMessage builds it: a placeholder entry is one plain line. */
const joined = (key: Exclude<keyof typeof FAILURE_PENDING_COPY, "succeededCount">): string => {
  const copy = FAILURE_PENDING_COPY[key];
  if (typeof copy === "string") return copy;
  return [copy.happened, copy.cause, copy.next].join(" ");
};

const UNKNOWN_MESSAGE = joined("unknown");

const TIMEOUT_NO_CLOUD: readonly ProviderOutcome[] = [
  { provider: "local", outcome: "timeout" },
  { provider: "anthropic", outcome: "not_configured" },
];

describe("failureMessage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(CODES)("%s returns its own copy, not the unknown copy", (code) => {
    const result = failureMessage(code);
    expect(result.message).toBe(joined(code));
    if (code !== "unknown") expect(result.message).not.toBe(UNKNOWN_MESSAGE);
  });

  it("returns the placeholder line for no_engine and secret_blocked", () => {
    expect(failureMessage("no_engine").message).toBe(
      "No model is available: check Settings, Local model and Cloud key.",
    );
    expect(failureMessage("secret_blocked").message).toBe(
      "A secret was found in the text, so it was not sent to the cloud.",
    );
  });

  it("accepts no_engine and secret_blocked as provider outcomes", () => {
    expect(isFailureOutcome("no_engine")).toBe(true);
    expect(isFailureOutcome("secret_blocked")).toBe(true);
    expect(isFailureOutcome("made_up_outcome")).toBe(false);
  });

  it("returns the message and the code as the first details line", () => {
    const result = failureMessage("relay_timeout", TIMEOUT_NO_CLOUD);
    expect(result.details).toBe("code: relay_timeout\nlocal: timeout\nanthropic: not_configured");
  });

  it("returns details with the code only when there is no outcome list", () => {
    expect(failureMessage("bad_key", []).details).toBe("code: bad_key");
  });

  it("says no cloud key was set and to add one in Settings when a timeout had no fallback", () => {
    expect(failureMessage("relay_timeout", TIMEOUT_NO_CLOUD).message).toBe(
      "The PC worker did not answer in time. No cloud key was set, so there was no fallback to a cloud model. Add a cloud key in Settings, then try again.",
    );
  });

  it("keeps the plain timeout copy when the cloud provider was tried", () => {
    const tried: readonly ProviderOutcome[] = [
      { provider: "local", outcome: "timeout" },
      { provider: "anthropic", outcome: "timeout" },
    ];
    expect(failureMessage("relay_timeout", tried).message).toBe(joined("relay_timeout"));
  });

  it("returns the unknown copy and warns once with the code for an unknown code", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = failureMessage("made_up_code");
    expect(result.message).toBe(UNKNOWN_MESSAGE);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("failureMessage: no copy for failure code", "made_up_code");
  });

  it("does not warn for a known code", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const code of CODES) failureMessage(code);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(CODES)("%s message never names a code or repeats the detail", (code) => {
    const { message } = failureMessage(code, TIMEOUT_NO_CLOUD);
    for (const name of CODES) expect(message, name).not.toContain(name);
    expect(message).not.toContain("not_configured");
    expect(message).not.toContain("code:");
  });
});
