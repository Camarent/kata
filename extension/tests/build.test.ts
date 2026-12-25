// @ts-nocheck
// @vitest-environment node
// The build tests run esbuild, which needs the Node realm; jsdom breaks its TextEncoder check.
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUNDLED_PACKAGES, licenseText } from "../build/licenses.mjs";
import { DIST_DIR_ENV, resolveDistDir, SCRIPTS, scriptBuildOptions } from "../build/build.mjs";

/** `npm --prefix extension test` runs with the extension folder as cwd. */
const EXTENSION_DIR = process.cwd();
/** Output root of every build this file runs; removed when the file ends, so extension/dist is never written. */
const DIST_ROOT = mkdtempSync(join(tmpdir(), "kata-build-dist-"));
/** Environment for `npm run build` calls: the build writes into DIST_ROOT. */
const BUILD_ENV = { ...process.env, [DIST_DIR_ENV]: DIST_ROOT };
afterAll(() => {
  rmSync(DIST_ROOT, { recursive: true, force: true });
});
/** The build runs tsc and esbuild; allow it a generous window on a cold cache. */
const BUILD_TIMEOUT_MS = 120_000;
const BROWSERS = ["firefox", "chrome"] as const;
/** Files every browser output folder must contain. */
const OUTPUT_FILES = [
  "manifest.json",
  "background.js",
  "content.js",
  "bridge.js",
  "sidepanelBoot.js",
  "sidepanel.html",
  "THIRD_PARTY_LICENSES",
  "webawesome/styles/layers.css",
  "webawesome/styles/themes/default.css",
  "webawesome/styles/color/palettes/default.css",
  "webawesome/styles/color/palettes/base.css",
  "webawesome/styles/color/variants.css",
  "webawesome/styles/color/variants/neutral.css",
];

function distPath(browser: string, file: string): string {
  return join(DIST_ROOT, browser, file);
}

function readManifest(browser: string): Record<string, unknown> {
  return JSON.parse(readFileSync(distPath(browser, "manifest.json"), "utf8"));
}

describe("built extension", () => {
  beforeAll(() => {
    execSync("npm run build", { cwd: EXTENSION_DIR, stdio: "pipe", env: BUILD_ENV });
  }, BUILD_TIMEOUT_MS);

  it.each(BROWSERS)("dist/%s has every output file", (browser) => {
    for (const file of OUTPUT_FILES) {
      expect(existsSync(distPath(browser, file)), file).toBe(true);
    }
  });

  it.each(BROWSERS)("dist/%s/content.js is a classic script: no top-level import or export", (browser) => {
    const source = readFileSync(distPath(browser, "content.js"), "utf8");
    // A classic script compiles as one; a top-level import or export is a SyntaxError.
    expect(() => new Script(source, { filename: "content.js" })).not.toThrow();
  });

  it.each(BROWSERS)("dist/%s/bridge.js is a classic script that carries the stub source", (browser) => {
    const source = readFileSync(distPath(browser, "bridge.js"), "utf8");
    // The stub text is injected into the page at run time; the bundle must hold it verbatim.
    expect(() => new Script(source, { filename: "bridge.js" })).not.toThrow();
    expect(source).toContain("win.claude");
  });

  it("firefox manifest uses sidebar_action and the gecko id, not side_panel", () => {
    const manifest = readManifest("firefox");
    expect(manifest.sidebar_action).toBeDefined();
    expect(manifest.side_panel).toBeUndefined();
    expect(manifest.browser_specific_settings).toEqual({
      gecko: { id: "kata@kata.invalid", strict_min_version: "128.0" },
    });
  });

  it.each(BROWSERS)("dist/%s takes its version from extension/package.json when the env var is unset", (browser) => {
    const packageVersion = JSON.parse(readFileSync(join(EXTENSION_DIR, "package.json"), "utf8")).version;
    expect(readManifest(browser).version).toBe(packageVersion);
  });

  it.each(BROWSERS)("dist/%s takes its version from KATA_EXTENSION_VERSION when it is x.y.z", (browser) => {
    execSync("npm run build", {
      cwd: EXTENSION_DIR,
      stdio: "pipe",
      env: { ...BUILD_ENV, KATA_EXTENSION_VERSION: "9.8.7" },
    });
    expect(readManifest(browser).version).toBe("9.8.7");
  }, BUILD_TIMEOUT_MS);

  it.each(["1.2", "v1.2.3", "1.2.3-beta", ""])("the build fails when KATA_EXTENSION_VERSION is %j", (bad) => {
    expect(() =>
      execSync("npm run build", {
        cwd: EXTENSION_DIR,
        stdio: "pipe",
        env: { ...BUILD_ENV, KATA_EXTENSION_VERSION: bad },
      }),
    ).toThrow();
  }, BUILD_TIMEOUT_MS);

  it("firefox manifest sets the extension page CSP without upgrade-insecure-requests", () => {
    const manifest = readManifest("firefox");
    expect(manifest.content_security_policy).toEqual({
      extension_pages: "script-src 'self';",
    });
  });

  it("chrome manifest sets no content_security_policy", () => {
    const manifest = readManifest("chrome");
    expect(manifest.content_security_policy).toBeUndefined();
  });

  it("chrome manifest uses side_panel, not sidebar_action", () => {
    const manifest = readManifest("chrome");
    expect(manifest.side_panel).toBeDefined();
    expect(manifest.sidebar_action).toBeUndefined();
  });

  it.each(BROWSERS)("dist/%s manifest requires the loopback hosts and asks for the other origins at run time", (browser) => {
    const manifest = readManifest(browser);
    expect(manifest.host_permissions).toEqual([
      "http://127.0.0.1/*",
      "http://localhost/*",
      "http://[::1]/*",
    ]);
    expect(manifest.optional_host_permissions).toEqual([
      "https://*/*",
      "http://*/*",
      "https://api.anthropic.com/*",
    ]);
  });

  it.each(BROWSERS)("dist/%s/THIRD_PARTY_LICENSES names preact and webawesome", (browser) => {
    const text = readFileSync(distPath(browser, "THIRD_PARTY_LICENSES"), "utf8");
    expect(text).toContain("=== preact ");
    expect(text).toContain("=== @awesome.me/webawesome ");
  });
});

describe("output root", () => {
  it("resolveDistDir returns the default when the env var is unset", () => {
    expect(resolveDistDir({}, "/repo/extension/dist")).toBe("/repo/extension/dist");
  });

  it("resolveDistDir returns the env value when it is an absolute path", () => {
    expect(resolveDistDir({ [DIST_DIR_ENV]: "/tmp/out" }, "/repo/extension/dist")).toBe("/tmp/out");
  });

  it.each(["relative/out", ""])("resolveDistDir throws when the env var is %j", (bad) => {
    expect(() => resolveDistDir({ [DIST_DIR_ENV]: bad }, "/repo/extension/dist")).toThrow(DIST_DIR_ENV);
  });
});

describe("bundle JSX and licence options", () => {
  it.each(SCRIPTS)("$out is bundled with the Preact automatic JSX runtime", (script) => {
    const options = scriptBuildOptions(script, "unused");
    expect(options.jsx).toBe("automatic");
    expect(options.jsxImportSource).toBe("preact");
  });

  it("THIRD_PARTY_LICENSES names the version the lock installs for every bundled package", async () => {
    const lock = JSON.parse(readFileSync(join(EXTENSION_DIR, "package-lock.json"), "utf8")) as {
      packages: Record<string, { version: string; dev?: boolean }>;
    };
    const text = await licenseText(join(EXTENSION_DIR, "node_modules"));
    for (const name of BUNDLED_PACKAGES) {
      const entry = lock.packages[`node_modules/${name}`];
      expect(entry, `${name} is in the lock`).toBeDefined();
      // A dev-only entry is not shipped; naming it would list the wrong copy.
      expect(entry.dev, `${name} is not dev-only`).not.toBe(true);
      expect(text).toContain(`=== ${name} ${entry.version} (`);
    }
  });

  it("licenseText throws when a bundled package has no licence file", async () => {
    const root = mkdtempSync(join(tmpdir(), "kata-licence-"));
    try {
      const packageDir = join(root, "bare-pkg");
      mkdirSync(packageDir);
      writeFileSync(join(packageDir, "package.json"), JSON.stringify({ name: "bare-pkg", version: "1.0.0", license: "MIT" }));
      await expect(licenseText(root, ["bare-pkg"])).rejects.toThrow("bare-pkg has no licence file");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

