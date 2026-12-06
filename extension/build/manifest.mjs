/**
 * Composes the browser-specific MV3 manifest from `manifest.base.json`.
 *
 * Pure function: no file system access. The caller reads the base file and writes the result.
 *
 * Firefox: `browser_specific_settings.gecko.id` is `kata@kata.invalid` (a reserved domain, so it
 * never collides with a real add-on); `strict_min_version` is `128.0` (the chosen minimum, see
 * docs/decisions.md). Change both only together with the Firefox add-on listing.
 *
 * `manifest.version` is stamped by the caller (see `build.mjs`), never read from `base`.
 */

import { createHash } from "node:crypto";

/** Gecko add-on id for the Firefox build. */
const GECKO_ID = "kata@kata.invalid";

/** Lowest Firefox version the extension runs on. */
const GECKO_MIN_VERSION = "128.0";

/** Name of the side panel page, relative to the extension root. */
const PANEL_PAGE = "sidepanel.html";

/** Name of the background script, relative to the extension root. */
const BACKGROUND_SCRIPT = "background.js";

/**
 * Extension page CSP for the Firefox build. It omits `upgrade-insecure-requests`, which Firefox
 * rejects for extension pages, so the manifest loads there.
 */
const GECKO_EXTENSION_PAGES_CSP = "script-src 'self';";

/**
 * Returns the Chrome extension id that a manifest `key` pins: the first 32 hex digits of the
 * SHA-256 of the DER public key, each digit mapped 0-f to a-p (Chrome's id alphabet).
 * @param {string} publicKeyBase64 Base64 DER (SubjectPublicKeyInfo) key, as written in the manifest `key`.
 * @returns {string} 32 lowercase letters a-p.
 */
export function chromeExtensionId(publicKeyBase64) {
  const digest = createHash("sha256").update(Buffer.from(publicKeyBase64, "base64")).digest("hex");
  return [...digest.slice(0, 32)].map((digit) => String.fromCharCode("a".charCodeAt(0) + parseInt(digit, 16))).join("");
}

/**
 * Returns the manifest for one browser.
 * @param {object} base Parsed `manifest.base.json`; not modified.
 * @param {"chrome" | "firefox"} browser Target browser.
 * @param {string} version Extension version written to `manifest.version`.
 * @param {string} [chromeKey] Base64 public key; when given, the Chrome manifest gets it as `key`
 *   so the extension id is stable. Never written to the Firefox manifest.
 * @returns {object} A new manifest object.
 */
export function composeManifest(base, browser, version, chromeKey) {
  const manifest = structuredClone(base);
  manifest.version = version;
  if (browser === "chrome") {
    manifest.permissions = [...base.permissions, "sidePanel"];
    if (chromeKey !== undefined) manifest.key = chromeKey;
    manifest.side_panel = { default_path: PANEL_PAGE };
    manifest.background = { service_worker: BACKGROUND_SCRIPT, type: "module" };
    return manifest;
  }
  if (browser === "firefox") {
    // Firefox rejects "permissions" as a manifest permission; its permissions API needs no entry.
    manifest.permissions = base.permissions.filter((name) => name !== "permissions");
    manifest.sidebar_action = { default_panel: PANEL_PAGE };
    manifest.background = { scripts: [BACKGROUND_SCRIPT], type: "module" };
    manifest.browser_specific_settings = {
      gecko: { id: GECKO_ID, strict_min_version: GECKO_MIN_VERSION },
    };
    manifest.content_security_policy = { extension_pages: GECKO_EXTENSION_PAGES_CSP };
    return manifest;
  }
  throw new Error(`unknown browser: ${browser}`);
}
