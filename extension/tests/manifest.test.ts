// @ts-nocheck
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chromeExtensionId, composeManifest } from "../build/manifest.mjs";
import { readChromeKey, writeManifest } from "../build/chromeKey.mjs";
import { LOOPBACK_ORIGIN_PATTERNS } from "../src/localModelPermission";
import { validateServerUrl } from "../src/serverUrl";

/** `npm --prefix extension test` runs with the extension folder as cwd. */
const EXTENSION_DIR = process.cwd();
/** The shared manifest fields; browser-specific keys are added by `composeManifest`. */
const base = JSON.parse(readFileSync(join(EXTENSION_DIR, "manifest.base.json"), "utf-8"));
/** Version passed by the build; `composeManifest` writes it to `manifest.version`. */
const VERSION = "1.2.3";
/** The tracked public key (extension/chrome-key.pub) and the Chrome id it pins; both read from the repo. */
const TRACKED_KEY = readFileSync(join(EXTENSION_DIR, "chrome-key.pub"), "utf-8").trim();
const TRACKED_ID = "hjbjaogmeinpgcojhonmapjeebchmcbk";

describe("composeManifest", () => {
  it("base has no <all_urls>; content script matches http(s) only", () => {
    expect(JSON.stringify(base)).not.toContain("<all_urls>");
    expect(base.content_scripts[0].matches).toEqual(["http://*/*", "https://*/*"]);
  });

  it("base asks only for the permissions in use; storage is the one the pin position needs", () => {
    expect(base.permissions).toEqual(["storage", "activeTab", "scripting", "permissions", "identity", "alarms"]);
  });

  it("base declares the identity permission; both browsers keep it for browser sign-in", () => {
    expect(base.permissions).toContain("identity");
    expect(composeManifest(base, "chrome", VERSION).permissions).toContain("identity");
    expect(composeManifest(base, "firefox", VERSION).permissions).toContain("identity");
  });

  it("base declares the permissions API; chrome keeps it, firefox drops it (invalid there)", () => {
    expect(base.permissions).toContain("permissions");
    expect(composeManifest(base, "chrome", VERSION).permissions).toContain("permissions");
    expect(composeManifest(base, "firefox", VERSION).permissions).not.toContain("permissions");
  });

  it("stamps the given version into both browsers and leaves the base version alone", () => {
    for (const browser of ["chrome", "firefox"] as const) {
      expect(composeManifest(base, browser, VERSION).version).toBe(VERSION);
    }
    expect(base.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(base.version).not.toBe(VERSION);
  });

  it("base static content scripts are content.js only; bridge.js is registered at runtime", () => {
    expect(base.content_scripts).toHaveLength(1);
    expect(base.content_scripts[0].js).toEqual(["content.js"]);
    expect(JSON.stringify(base)).not.toContain("bridge.js");
  });

  it("chrome adds sidePanel permission, side_panel and a module service worker", () => {
    const m = composeManifest(base, "chrome", VERSION);
    expect(m.permissions).toEqual(["storage", "activeTab", "scripting", "permissions", "identity", "alarms", "sidePanel"]);
    expect(m.side_panel).toEqual({ default_path: "sidepanel.html" });
    expect(m.background).toEqual({ service_worker: "background.js", type: "module" });
    expect(m.sidebar_action).toBeUndefined();
    expect(m.browser_specific_settings).toBeUndefined();
  });

  it("firefox adds sidebar_action, background scripts and gecko id without sidePanel", () => {
    const m = composeManifest(base, "firefox", VERSION);
    expect(m.permissions).toEqual(["storage", "activeTab", "scripting", "identity", "alarms"]);
    expect(m.permissions).not.toContain("sidePanel");
    expect(m.permissions).not.toContain("permissions");
    expect(m.side_panel).toBeUndefined();
    expect(m.sidebar_action).toEqual({ default_panel: "sidepanel.html" });
    expect(m.background).toEqual({ scripts: ["background.js"], type: "module" });
    expect(m.browser_specific_settings.gecko).toEqual({
      id: "kata@kata.invalid",
      strict_min_version: "128.0",
    });
  });

  it("keeps the shared fields in both browsers", () => {
    for (const browser of ["chrome", "firefox"] as const) {
      const m = composeManifest(base, browser, VERSION);
      expect(m.manifest_version).toBe(3);
      expect(m.optional_host_permissions).toEqual(base.optional_host_permissions);
      expect(m.content_scripts).toEqual(base.content_scripts);
    }
  });

  it("required host permissions are the loopback origins; no <all_urls>", () => {
    expect(base.host_permissions).toEqual(["http://127.0.0.1/*", "http://localhost/*", "http://[::1]/*"]);
    expect(JSON.stringify(base.host_permissions)).not.toContain("<all_urls>");
    for (const browser of ["chrome", "firefox"] as const) {
      expect(composeManifest(base, browser, VERSION).host_permissions).toEqual(base.host_permissions);
    }
  });

  it("optional host permissions are the http and https wildcards plus the Anthropic origin; no <all_urls>", () => {
    const optional: unknown = base.optional_host_permissions;
    expect(optional).toEqual([
      "https://*/*",
      "http://*/*",
      "https://api.anthropic.com/*",
    ]);
    expect(JSON.stringify(optional)).not.toContain("<all_urls>");
  });

  it("asks for the Anthropic origin as an optional host, never a required one", () => {
    const optional: string[] = base.optional_host_permissions;
    expect(optional).toContain("https://api.anthropic.com/*");
    for (const browser of ["chrome", "firefox"] as const) {
      const m = composeManifest(base, browser, VERSION);
      expect(m.optional_host_permissions).toContain("https://api.anthropic.com/*");
    }
  });

  it("asks for notifications as an optional permission; both browsers keep it and required permissions are unchanged", () => {
    expect(base.optional_permissions).toEqual(["notifications"]);
    expect(base.permissions).not.toContain("notifications");
    for (const browser of ["chrome", "firefox"] as const) {
      const m = composeManifest(base, browser, VERSION);
      expect(m.optional_permissions).toEqual(["notifications"]);
      expect(m.host_permissions).toEqual(base.host_permissions);
    }
  });

  it("source manifest names optional_permissions exactly once; JSON.parse would keep the last duplicate silently", () => {
    const raw = readFileSync(join(EXTENSION_DIR, "manifest.base.json"), "utf-8");
    expect(raw.split('"optional_permissions"').length - 1).toBe(1);
  });

  it("required host permissions list every loopback pattern the module can request", () => {
    for (const pattern of LOOPBACK_ORIGIN_PATTERNS) {
      expect(base.host_permissions).toContain(pattern);
      expect(base.optional_host_permissions).not.toContain(pattern);
    }
  });

  it.each(["https://example.org/", "https://example.org:8443/kata/", "https://[2001:db8::1]/"])(
    "covers the https origin validateServerUrl returns for %j",
    (input) => {
      const optional: string[] = base.optional_host_permissions;
      const result = validateServerUrl(input);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const covered = optional.some(
        (entry) => entry === result.pattern || (entry === "https://*/*" && result.pattern.startsWith("https://")),
      );
      expect(covered).toBe(true);
    },
  );

  it("does not modify the base manifest", () => {
    const before = JSON.stringify(base);
    composeManifest(base, "chrome", VERSION);
    composeManifest(base, "firefox", VERSION);
    expect(JSON.stringify(base)).toBe(before);
  });

  it("throws on an unknown browser", () => {
    expect(() => composeManifest(base, "safari" as never, VERSION)).toThrow("unknown browser: safari");
  });

  it("adds the key to the chrome manifest only when a chromeKey is given", () => {
    const withKey = composeManifest(base, "chrome", VERSION, TRACKED_KEY);
    expect(withKey.key).toBe(TRACKED_KEY);
    expect(composeManifest(base, "chrome", VERSION).key).toBeUndefined();
  });

  it("never writes the key into the firefox manifest, even when a chromeKey is passed", () => {
    const m = composeManifest(base, "firefox", VERSION, TRACKED_KEY);
    expect(m.key).toBeUndefined();
    expect(JSON.stringify(m)).not.toContain(TRACKED_KEY);
  });

  it("derives the pinned chrome id from the tracked key (known answer)", () => {
    expect(chromeExtensionId(TRACKED_KEY)).toBe(TRACKED_ID);
  });

  it("derives a 32-letter a-p id from the tracked key", () => {
    expect(chromeExtensionId(TRACKED_KEY)).toMatch(/^[a-p]{32}$/);
  });
});

describe("chrome key wiring (build.mjs)", () => {
  const tempDirs: string[] = [];

  /** Makes a temp folder for one test; afterEach removes it. */
  function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "kata-manifest-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("readChromeKey returns the trimmed key from chrome-key.pub", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "chrome-key.pub"), `  ${TRACKED_KEY}\n`);
    expect(await readChromeKey(dir)).toBe(TRACKED_KEY);
  });

  it.each(["", "   \n\t"])("readChromeKey throws on an empty key file (%j)", async (contents) => {
    const dir = tempDir();
    writeFileSync(join(dir, "chrome-key.pub"), contents);
    await expect(readChromeKey(dir)).rejects.toThrow("chrome-key.pub is empty");
  });

  it("writeManifest writes the key into the chrome manifest.json on disk", async () => {
    const dir = tempDir();
    await writeManifest(dir, "chrome", base, VERSION, TRACKED_KEY);
    const written = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf-8"));
    expect(written.key).toBe(TRACKED_KEY);
  });

  it("writeManifest leaves the key out of the firefox manifest.json on disk", async () => {
    const dir = tempDir();
    await writeManifest(dir, "firefox", base, VERSION, TRACKED_KEY);
    const written = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf-8"));
    expect(written.key).toBeUndefined();
  });
});
