import { afterEach, describe, expect, it, vi } from "vitest";
import {
  failureMessage,
  isFailureOutcome,
  providerOutcomes,
  type ProviderOutcome,
} from "../src/ui/failureMessages";
import { FAILURE_PENDING_COPY, PROVIDER_REASON_COPY, SCAN_STATUS_COPY } from "../src/ui/strings";
import { PROVIDER_REASONS, type ProviderReason } from "../src/providerReasons";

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
  if ("line" in copy) return copy.line;
  return [copy.happened, copy.cause, copy.next].join(" ");
};

const UNKNOWN_MESSAGE = joined("unknown");

/**
 * The codes whose next step is in Settings, each with the Settings page its banner button opens: the cloud
 * key codes open cloudKey, the local model codes open models.
 */
const SETTINGS_PAGE_BY_CODE: Readonly<Record<string, string>> = {
  no_engine: "models",
  relay_timeout_no_cloud_key: "cloudKey",
  model_error: "models",
  no_cloud_key: "cloudKey",
  bad_key: "cloudKey",
  permission_refused: "models",
  probe_failed: "models",
  http_404: "connection",
};
const SETTINGS_ACTION_CODES: ReadonlyArray<string> = Object.keys(SETTINGS_PAGE_BY_CODE);

/** The action a table entry carries, or undefined when it has none. */
const tableAction = (key: Exclude<keyof typeof FAILURE_PENDING_COPY, "succeededCount">): string | undefined => {
  const copy = FAILURE_PENDING_COPY[key];
  if (typeof copy === "string") return undefined;
  return "action" in copy ? copy.action : undefined;
};

const TABLE_CODES = (Object.keys(FAILURE_PENDING_COPY) as (keyof typeof FAILURE_PENDING_COPY)[]).filter(
  (key): key is Exclude<keyof typeof FAILURE_PENDING_COPY, "succeededCount"> => key !== "succeededCount",
);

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
    expect(failureMessage("no_engine").message).toBe(SCAN_STATUS_COPY.noEngine);
    expect(failureMessage("secret_blocked").message).toBe(
      "A secret was found in the text, so it was not sent to the cloud.",
    );
  });

  it("no_engine names one place, Settings, and carries the models action", () => {
    const { message, action } = failureMessage("no_engine");
    expect(message).toBe("No model available. Set up a local model or a cloud model under Cloud models in Settings.");
    expect(action).toBe("models");
  });

  it("the unknown failure reads the no-reason line of SCAN_STATUS_COPY and has no action", () => {
    const result = failureMessage("unknown");
    expect(result.message).toBe(SCAN_STATUS_COPY.noReason);
    expect(result).not.toHaveProperty("action");
  });

  it("a secret block has no action", () => {
    expect(failureMessage("secret_blocked")).not.toHaveProperty("action");
  });

  it("accepts no_engine and secret_blocked as provider outcomes", () => {
    expect(isFailureOutcome("no_engine")).toBe(true);
    expect(isFailureOutcome("secret_blocked")).toBe(true);
    expect(isFailureOutcome("made_up_outcome")).toBe(false);
  });

  it("returns the message and the code as the first details line", () => {
    const result = failureMessage("relay_timeout", TIMEOUT_NO_CLOUD);
    expect(result.details).toBe("Error code: relay_timeout\nlocal: timeout\nanthropic: not_configured");
  });

  it("returns details with the code only when there is no outcome list", () => {
    expect(failureMessage("bad_key", []).details).toBe("Error code: bad_key");
  });

  it("gives the cloud key page to a cloud key failure, and none to one whose next step is not Settings", () => {
    expect(failureMessage("bad_key").action).toBe("cloudKey");
    expect(failureMessage("relay_offline").action).toBeUndefined();
    expect(failureMessage("relay_timeout", TIMEOUT_NO_CLOUD).action).toBe("cloudKey");
  });

  it("gives the models page to a local model failure", () => {
    expect(failureMessage("model_error").action).toBe("models");
    expect(failureMessage("probe_failed").action).toBe("models");
  });

  it("gives the connection page to a server 404, where the server address lives", () => {
    expect(failureMessage("http_404").action).toBe("connection");
  });

  it.each(TABLE_CODES)("%s carries a settings action in the table exactly when it is a Settings code", (code) => {
    expect(tableAction(code) !== undefined).toBe(SETTINGS_ACTION_CODES.includes(code));
  });

  it.each(SETTINGS_ACTION_CODES)("%s reaches the banner with the Settings page it names", (code) => {
    expect(failureMessage(code).action, code).toBe(SETTINGS_PAGE_BY_CODE[code]);
  });

  it("says no cloud model was set up and to set one up under Cloud models when a timeout had no fallback", () => {
    expect(failureMessage("relay_timeout", TIMEOUT_NO_CLOUD).message).toBe(
      "The PC worker did not answer in time. No cloud model was set up, so there was no fallback to a cloud model. Set up a cloud model under Cloud models in Settings, then try again.",
    );
  });

  it("rejects a cloudKey copy that names the Test key button or the Cloud key page", () => {
    const copies = [...Object.values(PROVIDER_REASON_COPY), ...Object.values(FAILURE_PENDING_COPY)];
    const cloudKeyTexts = copies.flatMap((copy) => {
      if (typeof copy === "string" || !("action" in copy) || copy.action !== "cloudKey") return [];
      return Object.values<unknown>(copy).filter((text): text is string => typeof text === "string");
    });
    expect(cloudKeyTexts.length).toBeGreaterThan(0);
    for (const text of cloudKeyTexts) {
      expect(text).not.toMatch(/Test key|Cloud key/);
    }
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

  it("names the rule and the page text in the details for a user-side secret block", () => {
    const blocked = providerOutcomes([
      {
        provider: "anthropic",
        outcome: "secret_blocked",
        rule: "high_entropy",
        found_in: "user",
      },
    ]);
    expect(failureMessage("secret_blocked", blocked).details).toBe(
      "Error code: secret_blocked\nanthropic: secret_blocked\nblocked by rule high_entropy in the page text",
    );
  });

  it("names the instructions for a system-side secret block", () => {
    const blocked = providerOutcomes([
      {
        provider: "anthropic",
        outcome: "secret_blocked",
        rule: "github_token",
        found_in: "system",
      },
    ]);
    expect(failureMessage("secret_blocked", blocked).details).toBe(
      "Error code: secret_blocked\nanthropic: secret_blocked\nblocked by rule github_token in the instructions",
    );
  });

  it("gives no rule line when the rule has no found_in", () => {
    const blocked = providerOutcomes([
      { provider: "anthropic", outcome: "secret_blocked", rule: "high_entropy" },
    ]);
    expect(failureMessage("secret_blocked", blocked).details).toBe(
      "Error code: secret_blocked\nanthropic: secret_blocked",
    );
  });

  it("drops a rule that is not a secret kind and keeps the outcome", () => {
    const kept = providerOutcomes([
      {
        provider: "anthropic",
        outcome: "secret_blocked",
        rule: "made_up_rule",
        found_in: "user",
      },
    ]);
    expect(kept).toEqual([
      { provider: "anthropic", outcome: "secret_blocked", found_in: "user" },
    ]);
    expect(failureMessage("secret_blocked", kept).details).toBe(
      "Error code: secret_blocked\nanthropic: secret_blocked",
    );
  });

  it("drops a found_in outside system and user", () => {
    const kept = providerOutcomes([
      {
        provider: "anthropic",
        outcome: "secret_blocked",
        rule: "password_assignment",
        found_in: "page",
      },
    ]);
    expect(kept).toEqual([
      {
        provider: "anthropic",
        outcome: "secret_blocked",
        rule: "password_assignment",
      },
    ]);
  });

  it("keeps an entry whose rule, found_in and message are null, with no empty fields added", () => {
    const kept = providerOutcomes([
      { provider: "ollama", outcome: "timeout", rule: null, found_in: null, message: null },
    ]);
    expect(kept).toEqual([{ provider: "ollama", outcome: "timeout" }]);
  });
});

/** The banner text and the Settings action of each provider reason, as the add-on shows them. */
const PROVIDER_REASON_TEXT: Record<
  ProviderReason,
  { readonly message: string; readonly action: string | undefined }
> = {
  no_credit: {
    message:
      "The cloud provider refused the request because the account has no credit. The balance of this key is used up. Add credit at the provider, then try again.",
    action: "cloudKey",
  },
  key_rejected: {
    message:
      "The cloud provider rejected the key. The key is wrong, expired or revoked. Check the setup under Cloud models in Settings and save it again.",
    action: "cloudKey",
  },
  model_not_found: {
    message:
      "The cloud provider does not know the model. The model name is wrong or this key cannot use it. Check the provider and the model under Cloud models in Settings.",
    action: "cloudKey",
  },
  too_large: {
    message:
      "The text is too large for one request. The model or the server accepts less text at once. Select a shorter part, or choose another model in Settings.",
    action: "models",
  },
  secret_blocked: {
    message: "A secret was found in the text, so it was not sent to the cloud.",
    action: undefined,
  },
  offline: {
    message:
      "The cloud provider could not be reached. Your connection is down or the provider address is wrong. Check your connection, then try again.",
    action: undefined,
  },
  permission_missing: {
    message:
      "The browser does not allow access to the address of the cloud provider. Access to that address was not granted. Open Cloud models in Settings and press Test models to allow it.",
    action: "cloudKey",
  },
};

describe("failureMessage for the shared provider reasons", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(PROVIDER_REASONS)(
    "%s gives its text with no console warning",
    (reason) => {
      const warn = vi
        .spyOn(console, "warn")
        .mockImplementation(() => undefined);
      expect(failureMessage(reason).message).toBe(
        PROVIDER_REASON_TEXT[reason].message,
      );
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it.each(PROVIDER_REASONS)(
    "%s gives the Settings action its next step names, or none",
    (reason) => {
      expect(failureMessage(reason).action).toBe(
        PROVIDER_REASON_TEXT[reason].action,
      );
    },
  );
});

describe("failureMessage: a failed local call gets local wording", () => {
  it("model_error, the reason a local 401 or 404 posts, names the local model with no cloud wording or cloud key action", () => {
    const message = failureMessage("model_error");
    expect(message.message).not.toMatch(/cloud/i);
    expect(message.action).not.toBe("cloudKey");
  });
});
