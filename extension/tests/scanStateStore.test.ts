import { describe, expect, it } from "vitest";
import { createScanStateStore, SCAN_STATE_LIMIT, type ScanStateEntry } from "../src/scanStateStore";
import type { StorageArea } from "../src/tokenStore";

/** An in-memory storage area: the store reads and writes only through this interface. */
function memoryArea(): StorageArea & { items: Map<string, unknown> } {
  const items = new Map<string, unknown>();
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

function entryFor(pageKey: string): ScanStateEntry {
  return {
    pageKey,
    target: { areaId: 1, topicId: 2, area: "Area", topic: "Topic" },
    startedByPerson: true,
    blockIds: ["b1", "b2"],
    parts: [
      { chunkId: 0, state: "done" },
      { chunkId: 1, state: "failed", reason: "timeout", code: "E_TIMEOUT" },
    ],
    sentWithoutAsking: [0],
  };
}

describe("createScanStateStore", () => {
  it("keeps the newest fifty pages", async () => {
    const area = memoryArea();
    const store = createScanStateStore(area);
    for (let i = 0; i <= SCAN_STATE_LIMIT; i += 1) await store.write(entryFor(`https://ex.test/${i}`));
    expect(await store.read("https://ex.test/0")).toBeNull();
    expect(await store.read("https://ex.test/1")).not.toBeNull();
    expect(await store.read(`https://ex.test/${SCAN_STATE_LIMIT}`)).toEqual(entryFor(`https://ex.test/${SCAN_STATE_LIMIT}`));
  });

  it("drops a malformed entry", async () => {
    const area = memoryArea();
    const store = createScanStateStore(area);
    await store.write(entryFor("https://ex.test/good"));
    const stored = area.items.get("scanState");
    if (!Array.isArray(stored)) throw new Error("expected a stored list");
    area.items.set("scanState", [...stored, { pageKey: "https://ex.test/bad", parts: "not a list" }]);
    expect(await store.read("https://ex.test/bad")).toBeNull();
    expect(await store.read("https://ex.test/good")).toEqual(entryFor("https://ex.test/good"));
  });

  it("stores no page text, quote or concept name", async () => {
    const area = memoryArea();
    const store = createScanStateStore(area);
    const withText = { ...entryFor("https://ex.test/a"), pageText: "SECRET PAGE TEXT", quote: "SECRET QUOTE", concepts: ["SECRET CONCEPT"] };
    await store.write(withText);
    const raw = JSON.stringify(area.items.get("scanState"));
    expect(raw).not.toContain("SECRET PAGE TEXT");
    expect(raw).not.toContain("SECRET QUOTE");
    expect(raw).not.toContain("SECRET CONCEPT");
  });
});
