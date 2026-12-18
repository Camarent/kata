// Reads files with node:fs, which the typed test build does not load; same reason as tests/helpers/nodeFs.ts.
// @ts-nocheck
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** The core-mock test files that must not keep a `@ts-nocheck` header (the phase 1 test-types research list). */
const CORE_MOCK_TESTS = [
  "coreClient",
  "coreClientAllowedSources",
  "coreClientExamMode",
  "coreClientListItems",
  "coreClientPathEncoding",
  "coreClientRelay",
  "coreClientSourceRead",
  "coreClientSourceReadWait",
  "coreClientTracks",
  "cloudKeyLeak",
  "relayImageWire",
  "relayKeepaliveFlow",
  "relayLoop",
  "relayLoopConcurrency",
  "backgroundBackend",
  "backgroundExamMode",
  "bridge",
  "examModeGate",
  "identityWiring",
  "wiring",
  "sidepanelHandlers",
  "backgroundPanel",
  "backgroundRescanFailures",
  "backgroundRescanSingleFlight",
  "progressBridge",
  "oidcSettings",
  "sidepanelLink",
];

/** Legacy string-method forms of the core client: a `.request<` or `.requestStatus<` generic call. */
const LEGACY_CALLS = [".request<", ".requestStatus<"];

/** The add-on folder: the nearest ancestor of this file that holds package.json. No absolute path is written. */
function extensionRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, "package.json"))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error("add-on package.json not found above this file");
    dir = parent;
  }
  return dir;
}

/** Every .ts and .tsx file under a folder, recursively. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** True when a line of the text is the `// @ts-nocheck` header; the same text inside a string is not a header. */
function hasTsNoCheckHeader(text: string): boolean {
  return /^\s*\/\/\s*@ts-nocheck\s*$/m.test(text);
}

describe("legacy generic request is gone", () => {
  it("no add-on src file calls request< or requestStatus<", () => {
    const srcDir = join(extensionRoot(), "src");
    const offenders = sourceFiles(srcDir).filter((file) => {
      const text = readFileSync(file, "utf8");
      return LEGACY_CALLS.some((call) => text.includes(call));
    });
    expect(offenders).toEqual([]);
  });
});

describe("core-mock tests keep no @ts-nocheck header", () => {
  it("each listed core-mock test file has no @ts-nocheck header", () => {
    const testsDir = join(extensionRoot(), "tests");
    const offenders = CORE_MOCK_TESTS.filter((name) =>
      hasTsNoCheckHeader(readFileSync(join(testsDir, `${name}.test.ts`), "utf8")),
    );
    expect(offenders).toEqual([]);
  });

  describe("header detection", () => {
    const tempDirs = [];

    afterEach(() => {
      for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
    });

    function writeTemp(text) {
      const dir = mkdtempSync(join(tmpdir(), "noLegacyRequest-"));
      tempDirs.push(dir);
      const file = join(dir, "sample.test.ts");
      writeFileSync(file, text);
      return readFileSync(file, "utf8");
    }

    it("does not count a @ts-nocheck inside a string as a header", () => {
      const text = writeTemp('const marker = "// @ts-nocheck";\nexport {};\n');
      expect(hasTsNoCheckHeader(text)).toBe(false);
    });

    it("counts a @ts-nocheck on its own line as a header", () => {
      const text = writeTemp("// @ts-nocheck\nexport {};\n");
      expect(hasTsNoCheckHeader(text)).toBe(true);
    });
  });
});
