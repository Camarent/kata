import { describe, expect, it } from "vitest";
import { readFailureDetail } from "../src/coreClientModelhost";

describe("readFailureDetail", () => {
  it("keeps rule and found_in of a secret block", () => {
    const raw = [
      {
        provider: "anthropic",
        outcome: "secret_blocked",
        rule: "high_entropy",
        found_in: "user",
      },
    ];
    expect(readFailureDetail(raw)).toEqual([
      {
        provider: "anthropic",
        outcome: "secret_blocked",
        rule: "high_entropy",
        found_in: "user",
      },
    ]);
  });

  it("drops a rule that is not in the secret-kind vocabulary", () => {
    const raw = [
      {
        provider: "anthropic",
        outcome: "secret_blocked",
        rule: "free text: call me",
        found_in: "user",
      },
    ];
    expect(readFailureDetail(raw)).toEqual([
      { provider: "anthropic", outcome: "secret_blocked", found_in: "user" },
    ]);
  });

  it("drops a found_in that is not system or user", () => {
    const raw = [
      {
        provider: "anthropic",
        outcome: "secret_blocked",
        rule: "private_key",
        found_in: "page",
      },
    ];
    expect(readFailureDetail(raw)).toEqual([
      { provider: "anthropic", outcome: "secret_blocked", rule: "private_key" },
    ]);
  });

  it("returns an empty list when the detail is not an array", () => {
    expect(readFailureDetail({ provider: "anthropic" })).toEqual([]);
  });

  it("drops an entry whose outcome is outside the generated vocabulary", () => {
    const raw = [
      { provider: "ollama", outcome: "timeout" },
      { provider: "strata", outcome: "refused" },
    ];
    expect(readFailureDetail(raw)).toEqual([{ provider: "ollama", outcome: "timeout" }]);
  });

  it("drops entries without a string provider or outcome", () => {
    const raw = [{ provider: 3, outcome: "timeout" }, { provider: "strata" }, "junk"];
    expect(readFailureDetail(raw)).toEqual([]);
  });
});
