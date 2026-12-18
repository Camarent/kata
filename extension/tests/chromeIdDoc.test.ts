// @ts-nocheck
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { chromeExtensionId, composeManifest } from "../build/manifest.mjs";

/** `npm --prefix extension test` runs with the extension folder as cwd; the repo files are read by walking up from it. */
const EXTENSION_DIR = process.cwd();
const KEY_PATH = join(EXTENSION_DIR, "chrome-key.pub");
const DOC_PATH = join(EXTENSION_DIR, "..", "docs", "deployment.md");
const BASE_PATH = join(EXTENSION_DIR, "manifest.base.json");
/** Version passed to `composeManifest`; it does not affect the key. */
const VERSION = "1.2.3";

describe("documented Chrome redirect URL", () => {
  const key = readFileSync(KEY_PATH, "utf-8").trim();
  const doc = readFileSync(DOC_PATH, "utf-8");
  const id = chromeExtensionId(key);

  it("docs/deployment.md names the chromiumapp.org redirect URL of the pinned key id", () => {
    expect(doc).toContain(`https://${id}.chromiumapp.org/`);
  });

  it("the built Chrome manifest carries the tracked key, so its id matches the documented one", () => {
    const base = JSON.parse(readFileSync(BASE_PATH, "utf-8"));
    const manifest = composeManifest(base, "chrome", VERSION, key);
    expect(manifest.key).toBe(key);
    expect(chromeExtensionId(manifest.key)).toBe(id);
  });
});
