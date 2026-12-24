import { describe, expect, it } from "vitest";
import { createScannedPageStore, SCANNED_PAGES_LIMIT, type ScannedPageMemory } from "../src/scannedPages";
import type { StorageArea } from "../src/tokenStore";

/** An in-memory storage area: the store reads and writes only through this interface. */
function memoryArea(initial: Record<string, unknown> = {}): StorageArea & { items: Map<string, unknown> } {
  const items = new Map<string, unknown>(Object.entries(initial));
  return {
    items,
    async get(key) {
      return items.has(key) ? { [key]: items.get(key) } : {};
    },
    async set(record) {
      for (const [key, value] of Object.entries(record)) items.set(key, value);
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

const MEMORY: ScannedPageMemory = { rejected: ["b1"], unseen: ["b2"], empty: ["b3"] };

describe("createScannedPageStore", () => {
  it("returns null for a page that was never written", async () => {
    const store = createScannedPageStore(memoryArea());
    expect(await store.read("https://ex.test/a")).toBeNull();
  });

  it("reads back the memory written for a page", async () => {
    const store = createScannedPageStore(memoryArea());
    await store.write("https://ex.test/a", MEMORY);
    expect(await store.read("https://ex.test/a")).toEqual(MEMORY);
  });

  it("keeps the newest pages and drops the oldest first past the limit", async () => {
    const store = createScannedPageStore(memoryArea());
    for (let i = 0; i < SCANNED_PAGES_LIMIT; i += 1) await store.write(`https://ex.test/${i}`, MEMORY);
    // Rewriting page 0 makes it the newest, so the next new page drops page 1, not page 0.
    await store.write("https://ex.test/0", MEMORY);
    await store.write("https://ex.test/new", MEMORY);
    expect(await store.read("https://ex.test/0")).toEqual(MEMORY);
    expect(await store.read("https://ex.test/1")).toBeNull();
    expect(await store.read("https://ex.test/new")).toEqual(MEMORY);
  });

  it("empties every page on clear", async () => {
    const store = createScannedPageStore(memoryArea());
    await store.write("https://ex.test/a", MEMORY);
    await store.clear();
    expect(await store.read("https://ex.test/a")).toBeNull();
  });

  it("drops stored items that do not have the entry shape", async () => {
    const valid = { pageKey: "https://ex.test/a", rejected: ["b1"], unseen: [], empty: [] };
    const area = memoryArea({ scannedPages: [valid, { pageKey: "https://ex.test/bad", rejected: "b1" }, 7] });
    const store = createScannedPageStore(area);
    expect(await store.read("https://ex.test/a")).toEqual({ rejected: ["b1"], unseen: [], empty: [] });
    expect(await store.read("https://ex.test/bad")).toBeNull();
  });
});
