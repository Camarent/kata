// @ts-nocheck
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Read a file relative to the add-on folder. The folder is the nearest ancestor of this file that
 * holds package.json; the walk starts here, so no absolute path is written.
 */
export function readText(relativePath: string): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, "package.json"))) {
    const parent = dirname(dir);
    if (parent === dir) throw new Error("add-on package.json not found above this file");
    dir = parent;
  }
  return readFileSync(join(dir, relativePath), "utf8");
}
