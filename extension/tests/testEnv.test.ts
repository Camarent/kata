// @ts-nocheck node types are not in the test tsconfig; same as the other node-importing tests
import { existsSync } from "node:fs";
import { matchesGlob, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import nodeEnvFiles from "./nodeEnvFiles.json" with { type: "json" };
import testFilePattern from "./testFilePattern.json" with { type: "json" };

const repoRoot = resolve(import.meta.dirname, "../..");
const listed: string[] = nodeEnvFiles;

describe("node environment file list", () => {
  it("lists each file once", () => {
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("lists only files that exist", () => {
    const missing = listed.filter((file) => !existsSync(resolve(repoRoot, file)));
    expect(missing).toEqual([]);
  });

  it("lists only files the jsdom and node projects include", () => {
    const outside = listed.filter((file) => !matchesGlob(file, testFilePattern));
    expect(outside).toEqual([]);
  });
});
