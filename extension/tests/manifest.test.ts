import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { composeManifest } from "../build/manifest.mjs";
import { LOOPBACK_ORIGIN_PATTERNS } from "../src/localModelPermission";
import { validateServerUrl } from "../src/serverUrl";

/** `npm --prefix extension test` runs with the extension folder as cwd. */
const EXTENSION_DIR = process.cwd();
/** The shared manifest fields; browser-specific keys are added by `composeManifest`. */
const base = JSON.parse(readFileSync(join(EXTENSION_DIR, "manifest.base.json"), "utf-8"));
/** Version passed by the build; `composeManifest` writes it to `manifest.version`. */
const VERSION = "1.2.3";

describe("composeManifest", () => {
  it("base has no <all_urls>; content script matches http(s) only", () => {
    expect(JSON.stringify(base)).not.toContain("<all_urls>");
    expect(base.content_scripts[0].matches).toEqual(["http://*/*", "https://*/*"]);
  });

  it("base asks only for the permissions in use; storage is the one the pin position needs", () => {
    expect(base.permissions).toEqual(["storage", "activeTab", "scripting", "permissions", "identity"]);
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
    expect(m.permissions).toEqual(["storage", "activeTab", "scripting", "permissions", "identity", "sidePanel"]);
    expect(m.side_panel).toEqual({ default_path: "sidepanel.html" });
    expect(m.background).toEqual({ service_worker: "background.js", type: "module" });
    expect(m.sidebar_action).toBeUndefined();
    expect(m.browser_specific_settings).toBeUndefined();
  });

  it("firefox adds sidebar_action, background scripts and gecko id without sidePanel", () => {
    const m = composeManifest(base, "firefox", VERSION);
    expect(m.permissions).toEqual(["storage", "activeTab", "scripting", "identity"]);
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

  it("optional host permissions are the loopback origins plus http and https wildcards; no <all_urls>", () => {
    const optional: unknown = base.optional_host_permissions;
    expect(optional).toEqual([
      "http://127.0.0.1/*",
      "http://localhost/*",
      "http://[::1]/*",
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
      expect(m.host_permissions).toBeUndefined();
    }
  });

  it("optional host permissions list every loopback pattern the module can request", () => {
    for (const pattern of LOOPBACK_ORIGIN_PATTERNS) {
      expect(base.optional_host_permissions).toContain(pattern);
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

  it("has no fixed host_permissions in either browser", () => {
    for (const browser of ["chrome", "firefox"] as const) {
      expect(composeManifest(base, browser, VERSION).host_permissions).toBeUndefined();
    }
  });

  it("does not modify the base manifest", () => {
    const before = JSON.stringify(base);
    composeManifest(base, "chrome", VERSION);
    composeManifest(base, "firefox", VERSION);
    expect(JSON.stringify(base)).toBe(before);
  });

  it("throws on an unknown browser", () => {
    expect(() => composeManifest(base, "safari" as never, VERSION)).toThrow("unknown browser: safari");
  });

});
