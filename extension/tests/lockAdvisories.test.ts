// @vitest-environment node
// @ts-nocheck -- the test tsconfig has no node types; the other node:fs tests use the same opt-out.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** `npm --prefix extension test` runs with the extension folder as cwd. */
const LOCK_PATH = join(process.cwd(), "package-lock.json");
/** Lowest parse5 release that carries the fix for GHSA-wp8c-jm64-5g84. */
const MIN_PARSE5 = "8.1.1";

/** Split a dotted version into numeric parts; compare numbers, not strings. */
function versionParts(version: string): number[] {
  return version.split(".").map((part) => Number(part));
}

function isAtLeast(version: string, minimum: string): boolean {
  const have = versionParts(version);
  const need = versionParts(minimum);
  const length = Math.max(have.length, need.length);
  for (let i = 0; i < length; i += 1) {
    const a = have[i] ?? 0;
    const b = need[i] ?? 0;
    if (a !== b) {
      return a > b;
    }
  }
  return true;
}

/** Every installed copy of parse5 in the lock: [lock key, version]. */
function installedParse5Copies(): Array<[string, string]> {
  const lock: unknown = JSON.parse(readFileSync(LOCK_PATH, "utf8"));
  if (typeof lock !== "object" || lock === null || !("packages" in lock)) {
    throw new Error("package-lock.json has no packages map");
  }
  const packages = lock.packages;
  if (typeof packages !== "object" || packages === null) {
    throw new Error("package-lock.json packages is not an object");
  }
  const copies: Array<[string, string]> = [];
  for (const [key, entry] of Object.entries(packages)) {
    if (key.split("/").pop() !== "parse5") {
      continue;
    }
    const version: unknown = typeof entry === "object" && entry !== null ? (entry as { version?: unknown }).version : undefined;
    if (typeof version !== "string") {
      throw new Error(`lock entry ${key} has no version`);
    }
    copies.push([key, version]);
  }
  return copies;
}

describe("extension lock advisories", () => {
  it("has at least one parse5 copy in the lock", () => {
    expect(installedParse5Copies().length).toBeGreaterThan(0);
  });

  it(`every installed parse5 is at least ${MIN_PARSE5}`, () => {
    for (const [key, version] of installedParse5Copies()) {
      expect(isAtLeast(version, MIN_PARSE5), `${key} ${version}`).toBe(true);
    }
  });

  it("@parse5/tools and the @lit-labs/ssr render module load with parse5 8", async () => {
    const tools = await import("@parse5/tools");
    const render = await import("@lit-labs/ssr/lib/render.js");
    expect(tools).toBeDefined();
    expect(render.render).toBeTypeOf("function");
  });
});
