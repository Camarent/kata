// @ts-nocheck
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_RULES, MAX_SELECTOR_CHARS, parseRules } from "../src/examModeRules";
import defaultRulesFile from "../src/examModeRules.default.json";
import { DEFAULT_RULES, readExamQuestions } from "../src/examModeReader";

const CORE_RULES_RELATIVE = join("core", "kata_core", "exam_mode", "default_rules.json");

// Walk up from this test file until the core rules file is found.
function findCoreRulesFile(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = join(dir, CORE_RULES_RELATIVE);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) throw new Error(`core rules file ${CORE_RULES_RELATIVE} not found above the test file`);
    dir = parent;
  }
}

// Returns the `rules` array of a parsed rules file; throws when the shape is wrong.
function rulesArrayOf(raw: unknown): unknown[] {
  if (typeof raw !== "object" || raw === null || !("rules" in raw) || !Array.isArray(raw.rules)) {
    throw new Error("rules file has no rules array");
  }
  return raw.rules;
}

function validRule(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "valid",
    container: "[role='radiogroup']",
    option: "[role='radio']",
    question: "h2",
    picked: "aria-checked",
    ...overrides,
  };
}

function docOf(html: string): Document {
  return new DOMParser().parseFromString(html, "text/html");
}

describe("parseRules", () => {
  it("keeps a valid rule", () => {
    expect(parseRules({ rules: [validRule()] })).toEqual([validRule()]);
  });

  it("drops a rule with an unknown picked kind and keeps a valid decoy", () => {
    const raw = { rules: [validRule({ id: "bad", picked: "data-checked" }), validRule({ id: "good" })] };
    expect(parseRules(raw).map((r) => r.id)).toEqual(["good"]);
  });

  it("keeps a valid groupBy, tolerates a null one and drops an unknown one", () => {
    const raw = {
      rules: [
        validRule({ id: "by-name", groupBy: "name" }),
        validRule({ id: "null-gb", groupBy: null }),
        validRule({ id: "bad", groupBy: "color" }),
      ],
    };
    expect(parseRules(raw)).toEqual([{ ...validRule({ id: "by-name" }), groupBy: "name" }, validRule({ id: "null-gb" })]);
  });

  it("drops a rule whose selector has an angle bracket or semicolon", () => {
    const raw = {
      rules: [
        validRule({ id: "angle", container: "<div>" }),
        validRule({ id: "semi", option: "input;" }),
        validRule({ id: "good" }),
      ],
    };
    expect(parseRules(raw).map((r) => r.id)).toEqual(["good"]);
  });

  it("drops a rule whose selector is longer than the cap", () => {
    const long = "a".repeat(MAX_SELECTOR_CHARS + 1);
    const raw = { rules: [validRule({ id: "long", question: long }), validRule({ id: "good" })] };
    expect(parseRules(raw).map((r) => r.id)).toEqual(["good"]);
  });

  it("drops a rule that is not an object or misses a field", () => {
    const raw = { rules: ["text", null, { id: "partial" }, validRule({ id: "good" })] };
    expect(parseRules(raw).map((r) => r.id)).toEqual(["good"]);
  });

  it("returns an empty list when the input is not a rules file", () => {
    expect(parseRules("nope")).toEqual([]);
    expect(parseRules({ rules: "nope" })).toEqual([]);
  });

  it("caps the list at the maximum rule count", () => {
    const rules = Array.from({ length: MAX_RULES + 5 }, (_, i) => validRule({ id: `r${i}` }));
    expect(parseRules({ rules })).toHaveLength(MAX_RULES);
  });

  it("parses the bundled default rules to a non-empty list", () => {
    expect(parseRules(defaultRulesFile).length).toBeGreaterThan(0);
  });

  it("default rules match core", () => {
    const extensionPath = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "examModeRules.default.json");
    const coreRules = rulesArrayOf(JSON.parse(readFileSync(findCoreRulesFile(), "utf8")));
    const extensionRules = rulesArrayOf(JSON.parse(readFileSync(extensionPath, "utf8")));
    expect(extensionRules).toEqual(coreRules);
  });
});

describe("readExamQuestions with rules", () => {
  it("skips a rule whose selector the page rejects and reads with the valid decoy", () => {
    const doc = docOf(`
      <h2>Pick one</h2>
      <div role="radiogroup">
        <div role="radio" aria-checked="true" aria-label="Yes"></div>
        <div role="radio" aria-checked="false" aria-label="No"></div>
      </div>`);
    const rules = parseRules({ rules: [validRule({ id: "broken", container: "div[" }), validRule({ id: "decoy" })] });
    expect(readExamQuestions(doc, rules)).toEqual([
      { kind: "read", question: "Pick one", choices: ["Yes", "No"], picked: "Yes" },
    ]);
  });

  it("gives two readings for a page with two radio groups", () => {
    const doc = docOf(`
      <h2>First?</h2>
      <label><input type="radio" name="a" checked> One</label>
      <label><input type="radio" name="a"> Two</label>
      <h2>Second?</h2>
      <label><input type="radio" name="b"> Three</label>
      <label><input type="radio" name="b" checked> Four</label>`);
    expect(readExamQuestions(doc, DEFAULT_RULES)).toEqual([
      { kind: "read", question: "First?", choices: ["One", "Two"], picked: "One" },
      { kind: "read", question: "Second?", choices: ["Three", "Four"], picked: "Four" },
    ]);
  });

  it("reads nothing when the rule list is empty", () => {
    const doc = docOf(`
      <h2>First?</h2>
      <label><input type="radio" name="a" checked> One</label>
      <label><input type="radio" name="a"> Two</label>`);
    expect(readExamQuestions(doc, [])).toEqual([]);
  });

  it("caps question and choice text at 4000 characters", () => {
    const long = "x".repeat(5000);
    const doc = docOf(`
      <h2>${long}</h2>
      <label><input type="radio" name="a"> ${long}</label>
      <label><input type="radio" name="a"> Two</label>`);
    const [reading] = readExamQuestions(doc, DEFAULT_RULES);
    expect(reading).toMatchObject({ kind: "read" });
    if (reading?.kind !== "read") throw new Error("expected a read question");
    expect(reading.question).toHaveLength(4000);
    expect(reading.choices[0]).toHaveLength(4000);
  });
});
