/**
 * Builds the THIRD_PARTY_LICENSES text: the licence of every npm package the extension bundles.
 *
 * Each package is read from `node_modules/<name>`. Its licence file is the first file in the package
 * root named LICENSE, LICENCE or COPYING (any extension). A package with no licence file, or no string
 * `license` field, makes the function throw, so the build fails rather than ship an unlicensed bundle.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * npm packages bundled into the extension output: Preact, Web Awesome and the runtime packages
 * Web Awesome's components import (see docs/research/ui-foundation-libs.md).
 */
export const BUNDLED_PACKAGES = [
  "preact",
  "@awesome.me/webawesome",
  "lit",
  "lit-html",
  "lit-element",
  "@lit/reactive-element",
  "@lit/context",
  "@ctrl/tinycolor",
  "marked",
  "microlighter",
  "@floating-ui/dom",
  "@shoelace-style/localize",
  "@shoelace-style/animations",
  "composed-offset-position",
  // Nested copy that Web Awesome ships (the top-level nanoid is dev-only and a different version).
  "@awesome.me/webawesome/node_modules/nanoid",
];

const LICENCE_FILE = /^(LICEN[SC]E|COPYING)(\.|$)/i;

/**
 * Reads one package's name, version, licence id and licence text from `nodeModulesDir`.
 * @param {string} nodeModulesDir Folder that holds the installed packages.
 * @param {string} name npm package name, scoped names included.
 * @returns {Promise<{ name: string, version: string, license: string, text: string }>}
 */
async function packageLicence(nodeModulesDir, name) {
  const packageDir = join(nodeModulesDir, name);
  const manifest = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));
  if (typeof manifest.license !== "string") throw new Error(`bundled package ${name} has no license field`);
  const file = (await readdir(packageDir)).sort().find((entry) => LICENCE_FILE.test(entry));
  if (file === undefined) throw new Error(`bundled package ${name} has no licence file`);
  const text = await readFile(join(packageDir, file), "utf8");
  return { name, version: String(manifest.version), license: manifest.license, text };
}

/**
 * Returns the THIRD_PARTY_LICENSES text for `packageNames`, one block per package, in the order given.
 * @param {string} nodeModulesDir Folder that holds the installed packages (extension/node_modules).
 * @param {ReadonlyArray<string>} [packageNames] Packages to list; defaults to BUNDLED_PACKAGES.
 * @returns {Promise<string>}
 */
export async function licenseText(nodeModulesDir, packageNames = BUNDLED_PACKAGES) {
  const infos = await Promise.all(packageNames.map((name) => packageLicence(nodeModulesDir, name)));
  return infos.map((info) => `=== ${info.name} ${info.version} (${info.license}) ===\n\n${info.text.trimEnd()}\n`).join("\n");
}
