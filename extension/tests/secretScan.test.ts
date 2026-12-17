// @ts-nocheck
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import cases from "./fixtures/secret-scan-cases.json";
import { SECRET_KINDS, scanSecrets, type SecretKind } from "../src/secretScan";

const TESTS_DIR = dirname(fileURLToPath(import.meta.url));
const EXTENSION_SCANNER = join(TESTS_DIR, "../src/secretScan.ts");
const CORE_SCANNER = join(TESTS_DIR, "../../core/kata_core/egress/scanner.py");
const URL_PATH_ANCHOR = /URL_PATH_MIN_ENTROPY = ([0-9.]+)/g;

// Reads the value after the one anchor in a scanner source. Zero or several anchors throw, so a
// decoy copy of the constant cannot silently win the comparison.
function readUrlPathMinEntropy(path: string): number {
  const source = readFileSync(path, "utf8");
  const matches = [...source.matchAll(URL_PATH_ANCHOR)];
  if (matches.length !== 1) {
    throw new Error(
      `expected one "URL_PATH_MIN_ENTROPY =" anchor in ${path}, found ${matches.length}`,
    );
  }
  return Number(matches[0]?.[1]);
}

// The shared case file holds placeholders instead of key literals; the pytest reads the same
// file and fills them with the same values. Literals are split so no key shape sits in source.
const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";
const GITHUB_TOKEN =
  "gh" + "p_" + "a1B2c3D4e5" + "F6g7H8i9J0" + "k1L2m3N4o5" + "P6q7R8";
const PRIVATE_KEY_HEADER = "-----BEGIN " + "OPENSSH PRIVATE KEY-----";
const PASSWORD_LINE = "password" + ": hunter2";
const HIGH_ENTROPY = "q8Zr1Lx0Pk7Vn3Bm9Wc2Ty6Hd4Js5Ga";
// Entropy boundary tokens: one character each side of 4.0 bits, same length class (20+).
const LOW_ENTROPY_TOKEN =
  "abcdefghijk" + "ll" + "mm" + "nn" + "oo" + "ppp" + "qqqq";
const HIGH_ENTROPY_TOKEN = "abcdefghijklm" + "nnooppqq" + "rrr";

const FILLERS: Readonly<Record<string, string>> = {
  "{AWS_KEY}": AWS_KEY,
  "{GITHUB_TOKEN}": GITHUB_TOKEN,
  "{PRIVATE_KEY_HEADER}": PRIVATE_KEY_HEADER,
  "{PASSWORD_LINE}": PASSWORD_LINE,
  "{HIGH_ENTROPY}": HIGH_ENTROPY,
};

interface SecretCase {
  readonly name: string;
  readonly text: string;
  readonly expect: "finding" | "clean";
  readonly kind: SecretKind | null;
}

function isSecretKind(value: unknown): value is SecretKind {
  return SECRET_KINDS.some((kind) => kind === value);
}

function isSecretCase(value: unknown): value is SecretCase {
  if (typeof value !== "object" || value === null) return false;
  return (
    "name" in value &&
    typeof value.name === "string" &&
    "text" in value &&
    typeof value.text === "string" &&
    "expect" in value &&
    (value.expect === "finding" || value.expect === "clean") &&
    "kind" in value &&
    (value.kind === null || isSecretKind(value.kind))
  );
}

function loadCases(value: unknown): SecretCase[] {
  if (!(Array.isArray(value) && value.every(isSecretCase))) {
    throw new Error(
      "secret-scan-cases.json does not match the SecretCase shape",
    );
  }
  return value;
}

function fillPlaceholders(text: string): string {
  return Object.entries(FILLERS).reduce(
    (filled, [placeholder, value]) => filled.replaceAll(placeholder, value),
    text,
  );
}

const SECRET_CASES = loadCases(cases);

describe("scanSecrets", () => {
  it.each(SECRET_CASES)("$name", (secretCase) => {
    const findings = scanSecrets(fillPlaceholders(secretCase.text));
    if (secretCase.expect === "clean") {
      expect(findings).toEqual([]);
      return;
    }
    expect(findings.map((finding) => finding.kind)).toContain(secretCase.kind);
  });

  it("reports a repeated single character run as clean (entropy threshold)", () => {
    expect(scanSecrets("token " + "a".repeat(24))).toEqual([]);
  });

  it("keeps a 20+ character token under the 4.0 bit threshold clean", () => {
    // 26 characters, 3.90 bits per character.
    expect(scanSecrets(`token ${LOW_ENTROPY_TOKEN} end`)).toEqual([]);
  });

  it("flags a 20+ character token just over the 4.0 bit threshold", () => {
    // 24 characters, 4.05 bits per character.
    const kinds = scanSecrets(`token ${HIGH_ENTROPY_TOKEN} end`).map(
      (finding) => finding.kind,
    );
    expect(kinds).toEqual(["high_entropy"]);
  });

  it("counts the offset in code points, as the Python scanner does", () => {
    // The emoji is one code point but two UTF-16 units: the key starts at code point 2.
    expect(scanSecrets(`\u{1F600} ${AWS_KEY}`)).toEqual([
      { rule: "aws_access_key", kind: "aws_access_key", offset: 2 },
    ]);
  });

  it("keeps URL_PATH_MIN_ENTROPY equal to the Python scanner's value", () => {
    expect(readUrlPathMinEntropy(EXTENSION_SCANNER)).toBe(
      readUrlPathMinEntropy(CORE_SCANNER),
    );
  });

  it("never puts the matched text in a finding", () => {
    const findings = scanSecrets(`x ${AWS_KEY}`);
    expect(findings.length).toBeGreaterThan(0);
    for (const finding of findings) {
      expect(Object.values(finding)).not.toContain(AWS_KEY);
      expect(JSON.stringify(finding)).not.toContain(AWS_KEY);
    }
  });
});
