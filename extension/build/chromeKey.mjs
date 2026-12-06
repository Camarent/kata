/**
 * Reads the tracked Chrome public key and writes the manifest that carries it.
 *
 * Kept apart from `build.mjs` so tests can import it without loading esbuild.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { composeManifest } from "./manifest.mjs";

/** Tracked public key pinning the Chrome extension id; the private key is never in the repo. */
const CHROME_KEY_FILE = "chrome-key.pub";

/**
 * Reads the tracked Chrome public key from `<extensionDir>/chrome-key.pub`, trimmed.
 * Throws when the file holds no key: a manifest with an empty `key` is rejected by Chrome.
 * @param {string} extensionDir Extension folder that holds the key file.
 * @returns {Promise<string>} Base64 public key.
 */
export async function readChromeKey(extensionDir) {
  const key = (await readFile(join(extensionDir, CHROME_KEY_FILE), "utf8")).trim();
  if (key === "") throw new Error(`${CHROME_KEY_FILE} is empty; it must hold the base64 public key`);
  return key;
}

/**
 * Writes `manifest.json` for one browser into `outDir`, creating the folder when missing.
 * @param {string} outDir Output folder for the browser.
 * @param {string} browser Target browser.
 * @param {object} base Parsed `manifest.base.json`.
 * @param {string} version Extension version for `manifest.version`.
 * @param {string} chromeKey Base64 public key passed to `composeManifest`.
 */
export async function writeManifest(outDir, browser, base, version, chromeKey) {
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, "manifest.json"), `${JSON.stringify(composeManifest(base, browser, version, chromeKey), null, 2)}\n`);
}
