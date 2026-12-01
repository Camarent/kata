/**
 * Builds the extension for each browser into `dist/<browser>/`.
 *
 * Usage: `node build/build.mjs [chrome|firefox]`. Without an argument both browsers are built.
 * Each selected browser's output folder is removed first, then written: manifest.json (from
 * `composeManifest`), the bundled scripts, and a copy of sidepanel.html.
 *
 * The manifest version is `KATA_EXTENSION_VERSION` when set (it must be `x.y.z`, else the build
 * fails), otherwise the `version` of extension/package.json. `KATA_EXTENSION_OIDC_AUTHORITY` and
 * `KATA_EXTENSION_OIDC_CLIENT_ID`, when set, replace the Pocket ID placeholders of `src/config.ts`.
 */

import { build } from "esbuild";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { composeManifest } from "./manifest.mjs";

const EXTENSION_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = join(EXTENSION_DIR, "dist");
const BROWSERS = ["chrome", "firefox"];
const PANEL_PAGE = "sidepanel.html";
const VERSION_ENV = "KATA_EXTENSION_VERSION";
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;

/** Scripts bundled for every browser; `out` is relative to `dist/<browser>/`. */
const SCRIPTS = [
  { entry: "src/background.ts", out: "background.js", format: "esm" },
  { entry: "src/content.ts", out: "content.js", format: "iife" },
  { entry: "src/bridge.ts", out: "bridge.js", format: "iife" },
  { entry: "src/sidepanelBoot.ts", out: "sidepanelBoot.js", format: "esm" },
];

/**
 * Returns the browsers named on the command line, or all of them when none is named.
 * @param {string | undefined} requested Optional `argv[2]`.
 * @returns {string[]}
 */
function selectedBrowsers(requested) {
  if (requested === undefined) return BROWSERS;
  if (!BROWSERS.includes(requested)) throw new Error(`unknown browser: ${requested}`);
  return [requested];
}

/**
 * Returns the extension version: `env.KATA_EXTENSION_VERSION` when set, else `packageVersion`.
 * Throws unless the chosen value is `x.y.z`.
 * @param {Record<string, string | undefined>} env Environment (`process.env`).
 * @param {string} packageVersion `version` of extension/package.json.
 * @returns {string}
 */
export function resolveVersion(env, packageVersion) {
  const fromEnv = env[VERSION_ENV];
  const version = fromEnv === undefined ? packageVersion : fromEnv;
  if (!VERSION_PATTERN.test(version)) {
    const source = fromEnv === undefined ? "extension/package.json" : VERSION_ENV;
    throw new Error(`${source} must be x.y.z, got: ${version}`);
  }
  return version;
}

const OIDC_AUTHORITY_ENV = "KATA_EXTENSION_OIDC_AUTHORITY";
const OIDC_CLIENT_ID_ENV = "KATA_EXTENSION_OIDC_CLIENT_ID";
const HTTPS_ORIGIN_PATTERN = /^https:\/\/[^/\s]+$/;

/**
 * Returns the esbuild `define` map for the Pocket ID settings named in the environment.
 * `KATA_EXTENSION_OIDC_AUTHORITY` (an https origin, no trailing slash) and
 * `KATA_EXTENSION_OIDC_CLIENT_ID` replace the placeholders in `src/config.ts`; an unset variable
 * leaves its placeholder. Throws on an empty or malformed value.
 * @param {Record<string, string | undefined>} env Environment (`process.env`).
 * @returns {Record<string, string>}
 */
export function resolveOidcDefines(env) {
  const defines = {};
  const authority = env[OIDC_AUTHORITY_ENV];
  if (authority !== undefined) {
    if (!HTTPS_ORIGIN_PATTERN.test(authority)) {
      throw new Error(`${OIDC_AUTHORITY_ENV} must be an https origin without a trailing slash, got: ${authority}`);
    }
    defines.__KATA_OIDC_AUTHORITY__ = JSON.stringify(authority);
  }
  const clientId = env[OIDC_CLIENT_ID_ENV];
  if (clientId !== undefined) {
    if (clientId.trim() === "") throw new Error(`${OIDC_CLIENT_ID_ENV} must not be empty`);
    defines.__KATA_OIDC_CLIENT_ID__ = JSON.stringify(clientId.trim());
  }
  return defines;
}

/**
 * Writes the full output for one browser.
 * @param {string} browser Target browser.
 * @param {object} base Parsed `manifest.base.json`.
 * @param {string} version Extension version for `manifest.version`.
 * @param {Record<string, string>} define esbuild `define` map from `resolveOidcDefines`.
 */
async function buildBrowser(browser, base, version, define) {
  const outDir = join(DIST_DIR, browser);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "manifest.json"), `${JSON.stringify(composeManifest(base, browser, version), null, 2)}\n`);
  await copyFile(join(EXTENSION_DIR, PANEL_PAGE), join(outDir, PANEL_PAGE));
  for (const script of SCRIPTS) {
    await build({
      entryPoints: [join(EXTENSION_DIR, script.entry)],
      outfile: join(outDir, script.out),
      bundle: true,
      format: script.format,
      platform: "browser",
      target: "es2022",
      define,
      logLevel: "warning",
    });
  }
  console.log(`built ${browser}: ${outDir}`);
}

const base = JSON.parse(await readFile(join(EXTENSION_DIR, "manifest.base.json"), "utf8"));
const packageJson = JSON.parse(await readFile(join(EXTENSION_DIR, "package.json"), "utf8"));
const version = resolveVersion(process.env, packageJson.version);
const define = resolveOidcDefines(process.env);
for (const browser of selectedBrowsers(process.argv[2])) {
  await buildBrowser(browser, base, version, define);
}
