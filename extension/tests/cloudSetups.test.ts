import { describe, expect, it } from "vitest";
import {
  type CloudSetup,
  dropOldCloudKey,
  deleteSetup,
  loadCloudSetups,
  maskKey,
  MAX_LEVEL_ENTRIES,
  saveEntryTraits,
  saveLevel,
  saveSetup,
} from "../src/cloudSetups";
import type { StorageArea } from "../src/tokenStore";

/** In-memory chrome.storage.local stand-in; counts reads and writes. */
function makeArea(initial: Record<string, unknown> = {}): StorageArea & {
  data: Record<string, unknown>;
  readonly sets: number;
  readonly gets: number;
} {
  const data: Record<string, unknown> = { ...initial };
  let sets = 0;
  let gets = 0;
  return {
    data,
    get sets() {
      return sets;
    },
    get gets() {
      return gets;
    },
    async get(key: string) {
      gets += 1;
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      sets += 1;
      Object.assign(data, items);
    },
    async remove(key: string) {
      delete data[key];
    },
  };
}

const KEY = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234";

/** A setup with defaults the test overrides. */
function makeSetup(overrides: Partial<CloudSetup> = {}): CloudSetup {
  return {
    id: "s1",
    name: "Work",
    kind: "anthropic",
    baseUrl: "https://api.anthropic.com",
    apiKey: KEY,
    ...overrides,
  };
}

/** Stored value in the shape loadCloudSetups reads. */
function storedValue(
  setups: unknown[],
  quick: unknown[] = [],
  strong: unknown[] = [],
): Record<string, unknown> {
  return { cloudSetups: { setups, levels: { quick, strong } } };
}

describe("loadCloudSetups", () => {
  it("returns empty lists when nothing is stored", async () => {
    const area = makeArea();
    expect(await loadCloudSetups(area)).toEqual({
      setups: [],
      levels: { quick: [], strong: [] },
    });
  });

  it("stores setups and levels under the cloudSetups key", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    expect(Object.keys(area.data)).toEqual(["cloudSetups"]);
  });

  it("drops a malformed setup", async () => {
    const area = makeArea(storedValue([makeSetup(), { id: "bad" }]));
    expect((await loadCloudSetups(area)).setups.map((s) => s.id)).toEqual(["s1"]);
  });

  it("drops a malformed level entry", async () => {
    const area = makeArea(
      storedValue([makeSetup()], [{ setupId: "s1", model: "m", limitField: "nope", readsImages: null }]),
    );
    expect((await loadCloudSetups(area)).levels.quick).toEqual([]);
  });

  it("drops a level entry whose setup is missing", async () => {
    const area = makeArea(
      storedValue([makeSetup()], [{ setupId: "gone", model: "m", limitField: "max_tokens", readsImages: null }]),
    );
    expect((await loadCloudSetups(area)).levels.quick).toEqual([]);
  });
});

describe("saveSetup", () => {
  it("adds a new setup and replaces the one with the same id", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await saveSetup(area, makeSetup({ name: "Home" }));
    const stored = await loadCloudSetups(area);
    expect(stored.setups.map((s) => s.name)).toEqual(["Home"]);
  });

  it("rejects an empty name", async () => {
    await expect(saveSetup(makeArea(), makeSetup({ name: "   " }))).rejects.toThrow(/name is empty/);
  });

  it("rejects a name over 40 characters", async () => {
    await expect(saveSetup(makeArea(), makeSetup({ name: "x".repeat(41) }))).rejects.toThrow(/over 40/);
  });

  it("rejects a name another setup has, ignoring case", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup({ id: "s1", name: "Work" }));
    await expect(saveSetup(area, makeSetup({ id: "s2", name: "WORK" }))).rejects.toThrow(/already has this name/);
  });

  it("rejects an address checkCloudSettings refuses, and the error never holds the key", async () => {
    const area = makeArea();
    const attempt = saveSetup(area, makeSetup({ baseUrl: "http://example.com" }));
    await expect(attempt).rejects.toThrow(/https/);
    await expect(attempt).rejects.not.toThrow(KEY);
  });
});

describe("saveSetup key carry-over", () => {
  it("keeps the stored key when an edit leaves kind and origin unchanged", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await saveSetup(area, makeSetup({ name: "Home", apiKey: "" }));
    expect((await loadCloudSetups(area)).setups[0]?.apiKey).toBe(KEY);
  });

  it("refuses a changed kind with an empty key and asks for the key", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await expect(
      saveSetup(area, makeSetup({ kind: "openai", baseUrl: "https://api.openai.com", apiKey: "" })),
    ).rejects.toThrow(/enter the key again/);
  });

  it("refuses a new origin with an empty key and does not carry the stored key", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup({ kind: "openai", baseUrl: "https://a.example" }));
    await expect(
      saveSetup(area, makeSetup({ kind: "openai", baseUrl: "https://b.example", apiKey: "" })),
    ).rejects.toThrow(/enter the key again/);
  });

  it("keeps a keyless loopback setup's empty key when its address and port are edited", async () => {
    const area = makeArea();
    await saveSetup(
      area,
      makeSetup({ kind: "openai", baseUrl: "http://localhost:8080", apiKey: "" }),
    );
    await saveSetup(
      area,
      makeSetup({ kind: "openai", baseUrl: "http://localhost:9090/v1", apiKey: "" }),
    );
    const stored = await loadCloudSetups(area);
    expect(stored.setups[0]).toMatchObject({ baseUrl: "http://localhost:9090/v1", apiKey: "" });
  });
});

describe("saveSetup trait reset", () => {
  it("resets limitField and readsImages of its entries when the kind changes", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup({ kind: "openai", baseUrl: "https://a.example" }));
    await saveLevel(area, "quick", [{ setupId: "s1", model: "m" }]);
    await saveEntryTraits(area, "quick", "s1", "m", { limitField: "max_completion_tokens", readsImages: true });
    await saveSetup(area, makeSetup({ kind: "anthropic", baseUrl: "https://a.example", apiKey: KEY }));
    expect((await loadCloudSetups(area)).levels.quick[0]).toMatchObject({
      limitField: "max_tokens",
      readsImages: null,
    });
  });

  it("resets limitField and readsImages of its entries when the address changes", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup({ kind: "openai", baseUrl: "https://a.example" }));
    await saveLevel(area, "quick", [{ setupId: "s1", model: "m" }]);
    await saveEntryTraits(area, "quick", "s1", "m", { limitField: "max_completion_tokens", readsImages: true });
    await saveSetup(area, makeSetup({ kind: "openai", baseUrl: "https://b.example", apiKey: KEY }));
    expect((await loadCloudSetups(area)).levels.quick[0]).toMatchObject({
      limitField: "max_tokens",
      readsImages: null,
    });
  });
});

describe("saveLevel", () => {
  it("stores the ordered entries of one level", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await saveLevel(area, "strong", [{ setupId: "s1", model: "a" }, { setupId: "s1", model: "b" }]);
    expect((await loadCloudSetups(area)).levels.strong.map((e) => e.model)).toEqual(["a", "b"]);
  });

  it("rejects more entries than MAX_LEVEL_ENTRIES", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    const choices = Array.from({ length: MAX_LEVEL_ENTRIES + 1 }, (_, i) => ({ setupId: "s1", model: `m${String(i)}` }));
    await expect(saveLevel(area, "quick", choices)).rejects.toThrow(/at most 2/);
  });

  it("rejects an unknown setup", async () => {
    await expect(saveLevel(makeArea(), "quick", [{ setupId: "nope", model: "m" }])).rejects.toThrow(/not saved/);
  });

  it("rejects an empty model", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await expect(saveLevel(area, "quick", [{ setupId: "s1", model: " " }])).rejects.toThrow(/model is empty/);
  });

  it("rejects the same setup and model twice", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await expect(
      saveLevel(area, "quick", [{ setupId: "s1", model: "m" }, { setupId: "s1", model: "m" }]),
    ).rejects.toThrow(/appear twice/);
  });

  it("keeps the traits of an entry already in the level", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await saveLevel(area, "quick", [{ setupId: "s1", model: "m" }]);
    await saveEntryTraits(area, "quick", "s1", "m", { limitField: "max_completion_tokens", readsImages: false });
    await saveLevel(area, "quick", [{ setupId: "s1", model: "m" }]);
    expect((await loadCloudSetups(area)).levels.quick[0]).toMatchObject({
      limitField: "max_completion_tokens",
      readsImages: false,
    });
  });
});

describe("deleteSetup", () => {
  it("removes the setup and its entries from both lists in one write", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await saveLevel(area, "quick", [{ setupId: "s1", model: "m" }]);
    await saveLevel(area, "strong", [{ setupId: "s1", model: "n" }]);
    const before = area.sets;
    await deleteSetup(area, "s1");
    expect(area.sets - before).toBe(1);
    expect(await loadCloudSetups(area)).toEqual({ setups: [], levels: { quick: [], strong: [] } });
  });

  it("returns the levels that lost an entry", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await saveLevel(area, "strong", [{ setupId: "s1", model: "n" }]);
    expect(await deleteSetup(area, "s1")).toEqual(["strong"]);
  });
});

describe("saveEntryTraits", () => {
  it("writes limitField and readsImages of the matching entry", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    await saveLevel(area, "quick", [{ setupId: "s1", model: "m" }]);
    await saveEntryTraits(area, "quick", "s1", "m", { limitField: "max_completion_tokens", readsImages: true });
    expect((await loadCloudSetups(area)).levels.quick[0]).toMatchObject({
      limitField: "max_completion_tokens",
      readsImages: true,
    });
  });

  it("writes nothing when the entry is gone", async () => {
    const area = makeArea();
    await saveSetup(area, makeSetup());
    const before = area.sets;
    await saveEntryTraits(area, "quick", "s1", "m", { limitField: "max_tokens", readsImages: true });
    expect(area.sets).toBe(before);
  });
});

describe("dropOldCloudKey", () => {
  it("removes the cloudKey item without reading it", async () => {
    const area = makeArea({ cloudKey: { apiKey: KEY, baseUrl: "https://api.anthropic.com" } });
    const gets = area.gets;
    await dropOldCloudKey(area);
    expect("cloudKey" in area.data).toBe(false);
    expect(area.gets).toBe(gets);
  });
});

describe("maskKey", () => {
  it("shows the first 7 and last 4 characters", () => {
    expect(maskKey("sk-ant-api03-abcdefgh1234")).toBe("sk-ant-...1234");
  });

  it("shows no part of a key of 11 characters or fewer", () => {
    expect(maskKey("sk-ant-abc")).toBe("***");
    expect(maskKey("")).toBe("***");
  });
});
