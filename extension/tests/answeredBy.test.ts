import { describe, expect, it } from "vitest";
import {
  loadAnsweredBy,
  loadAnsweredByLevels,
  saveAnsweredBy,
  TRY_REASONS,
  type AnsweredRecord,
  type FailedRecord,
  type TryReason,
} from "../src/answeredBy";
import { answeredByText } from "../src/ui/answeredByStrings";
import type { StorageArea } from "../src/tokenStore";

/** In-memory storage area with the StorageArea shape. */
function memoryArea(): StorageArea {
  const items = new Map<string, unknown>();
  return {
    async get(key) {
      return items.has(key) ? { [key]: items.get(key) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

const CLAUDE_ANSWER: AnsweredRecord = {
  kind: "answered",
  setupName: "Claude",
  model: "claude-haiku-5-5",
  at: 1000,
  because: null,
};

const FALLBACK_ANSWER: AnsweredRecord = {
  kind: "answered",
  setupName: "DeepSeek",
  model: "deepseek-chat",
  at: 2000,
  because: { setupName: "Claude", reason: "no_credit" },
};

const FAILED_ANSWER: FailedRecord = {
  kind: "failed",
  tries: [
    { setupName: "Claude", model: "claude-haiku-5-5", reason: "no_credit" },
    { setupName: "DeepSeek", model: "deepseek-chat", reason: "cloud_error" },
  ],
  at: 3000,
};

describe("answered-by storage", () => {
  it("saves and loads the answered record of a level", async () => {
    const area = memoryArea();
    await saveAnsweredBy(area, "quick", CLAUDE_ANSWER);
    expect(await loadAnsweredBy(area, "quick")).toEqual(CLAUDE_ANSWER);
  });

  it("saves and loads a failed record of a level", async () => {
    const area = memoryArea();
    await saveAnsweredBy(area, "strong", FAILED_ANSWER);
    expect(await loadAnsweredBy(area, "strong")).toEqual(FAILED_ANSWER);
  });

  it("keeps the record of one level apart from the other level", async () => {
    const area = memoryArea();
    await saveAnsweredBy(area, "quick", CLAUDE_ANSWER);
    expect(await loadAnsweredBy(area, "strong")).toBeNull();
  });

  it("a newer save replaces the older record of the level", async () => {
    const area = memoryArea();
    await saveAnsweredBy(area, "strong", FAILED_ANSWER);
    await saveAnsweredBy(area, "strong", FALLBACK_ANSWER);
    expect(await loadAnsweredBy(area, "strong")).toEqual(FALLBACK_ANSWER);
  });

  it("loads null when nothing is stored", async () => {
    expect(await loadAnsweredBy(memoryArea(), "quick")).toBeNull();
  });

  it.each<[string, unknown]>([
    ["a string", "Claude"],
    ["an answered record without a model", { kind: "answered", setupName: "Claude", at: 1, because: null }],
    ["an answered record with a bad because", { ...CLAUDE_ANSWER, because: { setupName: "Claude", reason: "timeout" } }],
    ["an answered record with a missing time", { kind: "answered", setupName: "Claude", model: "m", because: null }],
    ["a failed record with a try that has no reason", { kind: "failed", tries: [{ setupName: "Claude", model: "m" }], at: 1 }],
    ["a failed record whose tries are not a list", { kind: "failed", tries: "Claude", at: 1 }],
    ["a record of an unknown kind", { kind: "pending", at: 1 }],
  ])("loads null for a malformed stored value: %s", async (_label, value) => {
    const area = memoryArea();
    await area.set({ "answeredBy.quick": value });
    expect(await loadAnsweredBy(area, "quick")).toBeNull();
  });

  it("loads every level that has a valid record and leaves out the others", async () => {
    const area = memoryArea();
    await saveAnsweredBy(area, "quick", CLAUDE_ANSWER);
    await area.set({ "answeredBy.strong": "broken" });
    expect(await loadAnsweredByLevels(area)).toEqual({ quick: CLAUDE_ANSWER });
  });
});

/** The phrase each try reason reads as after its setup name; typed over every reason, so a missing one does not compile. */
const PHRASE: Record<TryReason, string> = {
  no_credit: "had no credit",
  key_rejected: "rejected its key",
  offline: "was offline",
  cloud_error: "did not answer",
  no_vision: "cannot read images",
  model_not_found: "did not have the model",
  model_rejected: "rejected the model",
  too_large: "got a request too large",
  permission_missing: "had no permission for its address",
};

describe("answered-by text", () => {
  it("names the setup and model that answered when the first entry answered", () => {
    expect(answeredByText("quick", CLAUDE_ANSWER)).toBe("Quick: answered by Claude (claude-haiku-5-5).");
  });

  it("names the fallback setup and the reason the first one was passed over", () => {
    expect(answeredByText("strong", FALLBACK_ANSWER)).toBe(
      "Strong: answered by DeepSeek (deepseek-chat), because Claude had no credit.",
    );
  });

  it("names every failed try with its reason when no setup answered", () => {
    expect(answeredByText("strong", FAILED_ANSWER)).toBe("Strong: no answer. Claude had no credit, DeepSeek did not answer.");
  });

  it("reads a failed record with no tries as no answer", () => {
    expect(answeredByText("quick", { kind: "failed", tries: [], at: 1 })).toBe("Quick: no answer.");
  });

  it.each(TRY_REASONS)("gives the phrase of the %s reason for a fallback", (reason) => {
    const answer: AnsweredRecord = { ...FALLBACK_ANSWER, because: { setupName: "Claude", reason } };
    expect(answeredByText("strong", answer)).toBe(
      `Strong: answered by DeepSeek (deepseek-chat), because Claude ${PHRASE[reason]}.`,
    );
  });

  it.each(TRY_REASONS)("gives the phrase of the %s reason for a failed try", (reason) => {
    const answer: FailedRecord = { kind: "failed", tries: [{ setupName: "Claude", model: "m", reason }], at: 1 };
    expect(answeredByText("quick", answer)).toBe(`Quick: no answer. Claude ${PHRASE[reason]}.`);
  });
});
