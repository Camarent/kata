/**
 * Builds the extension for each browser into `dist/<browser>/`.
 *
 * Usage: `node build/build.mjs [chrome|firefox]`. Without an argument both browsers are built.
 * Each selected browser's output folder is removed first, then written: manifest.json (from
 * `composeManifest`), the bundled scripts, and a copy of sidepanel.html.
 *
 * The manifest version is `KATA_EXTENSION_VERSION` when set (it must be `x.y.z`, else the build
 * fails), otherwise the `version` of extension/package.json. The output root is `KATA_EXTENSION_DIST_DIR`
 * when set (an absolute path), otherwise extension/dist.
 */

import { build } from "esbuild";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readChromeKey, writeManifest } from "./chromeKey.mjs";
import { licenseText } from "./licenses.mjs";

const EXTENSION_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST_DIR = join(EXTENSION_DIR, "dist");
const BROWSERS = ["chrome", "firefox"];
const PANEL_PAGE = "sidepanel.html";
const LICENSES_FILE = "THIRD_PARTY_LICENSES";
/** Folder under `dist/<browser>/` for Web Awesome files; equal to WEB_AWESOME_DIR in ui/jsx/webAwesome.ts. */
const WEB_AWESOME_DIR = "webawesome";
const WEB_AWESOME_STYLES_SOURCE = join(EXTENSION_DIR, "node_modules", "@awesome.me", "webawesome", "dist", "styles");
/**
 * Theme files the panel imports (themes/default.css and every file it imports, down to the palette
 * base and the colour variants: a missing one leaves the --wa-color-* tokens unset, so a button has no fill).
 */
const WEB_AWESOME_STYLES = [
  "layers.css",
  "themes/default.css",
  "color/palettes/default.css",
  "color/palettes/base.css",
  "color/variants.css",
  "color/variants/brand.css",
  "color/variants/neutral.css",
  "color/variants/success.css",
  "color/variants/warning.css",
  "color/variants/danger.css",
];
const VERSION_ENV = "KATA_EXTENSION_VERSION";
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
/** Env var naming the output root; tests set it so their builds never touch extension/dist. */
export const DIST_DIR_ENV = "KATA_EXTENSION_DIST_DIR";
/** JSX in every bundled script uses Preact's automatic runtime (no `h` import needed). */
const JSX_OPTIONS = { jsx: "automatic", jsxImportSource: "preact" };

/** Scripts bundled for every browser; `out` is relative to `dist/<browser>/`. */
export const SCRIPTS = [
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

/**
 * Returns the output root: `env[DIST_DIR_ENV]` when set, else `defaultDistDir`. Throws unless the
 * chosen value is an absolute path, because the build removes `<root>/<browser>` before writing.
 * @param {Record<string, string | undefined>} env Environment (`process.env`).
 * @param {string} defaultDistDir Default output root, extension/dist.
 * @returns {string}
 */
export function resolveDistDir(env, defaultDistDir) {
  const fromEnv = env[DIST_DIR_ENV];
  if (fromEnv === undefined) return defaultDistDir;
  if (!isAbsolute(fromEnv)) throw new Error(`${DIST_DIR_ENV} must be an absolute path, got: ${fromEnv}`);
  return fromEnv;
}

/**
 * Returns the esbuild options that bundle one script into `outDir`.
 * @param {{ entry: string, out: string, format: "esm" | "iife" }} script One entry of SCRIPTS.
 * @param {string} outDir Output folder for the browser.
 * @returns {import("esbuild").BuildOptions}
 */
export function scriptBuildOptions(script, outDir) {
  return {
    entryPoints: [join(EXTENSION_DIR, script.entry)],
    outfile: join(outDir, script.out),
    bundle: true,
    format: script.format,
    platform: "browser",
    target: "es2022",
    logLevel: "warning",
    ...JSX_OPTIONS,
  };
}

/**
 * Copies the Web Awesome theme files into `outDir/webawesome/styles/`, keeping their relative layout
 * so the `@import` lines inside them still resolve.
 * @param {string} outDir Output folder for the browser.
 */
async function copyWebAwesomeStyles(outDir) {
  for (const file of WEB_AWESOME_STYLES) {
    const target = join(outDir, WEB_AWESOME_DIR, "styles", file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(WEB_AWESOME_STYLES_SOURCE, file), target);
  }
}

/**
 * Writes the full output for one browser.
 * @param {string} distDir Output root; the browser folder is `<distDir>/<browser>`.
 * @param {string} browser Target browser.
 * @param {object} base Parsed `manifest.base.json`.
 * @param {string} version Extension version for `manifest.version`.
 * @param {string} licenses Text written to THIRD_PARTY_LICENSES.
 * @param {string} chromeKey Base64 public key passed to `composeManifest`.
 */
async function buildBrowser(distDir, browser, base, version, licenses, chromeKey) {
  const outDir = join(distDir, browser);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await writeManifest(outDir, browser, base, version, chromeKey);
  await copyFile(join(EXTENSION_DIR, PANEL_PAGE), join(outDir, PANEL_PAGE));
  await writeFile(join(outDir, LICENSES_FILE), licenses);
  await copyWebAwesomeStyles(outDir);
  for (const script of SCRIPTS) {
    await build(scriptBuildOptions(script, outDir));
  }
  console.log(`built ${browser}: ${outDir}`);
}

/** Builds the selected browsers. Runs only when this file is the entry point, not when a test imports it. */
async function main() {
  const base = JSON.parse(await readFile(join(EXTENSION_DIR, "manifest.base.json"), "utf8"));
  const packageJson = JSON.parse(await readFile(join(EXTENSION_DIR, "package.json"), "utf8"));
  const version = resolveVersion(process.env, packageJson.version);
  const distDir = resolveDistDir(process.env, DIST_DIR);
  const licenses = await licenseText(join(EXTENSION_DIR, "node_modules"));
  const chromeKey = await readChromeKey(EXTENSION_DIR);
  for (const browser of selectedBrowsers(process.argv[2])) {
    await buildBrowser(distDir, browser, base, version, licenses, chromeKey);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
