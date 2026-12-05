import { describe, expect, it } from "vitest";
import { ANTHROPIC_BASE_URL } from "../src/config";
import { clearCloudKey, loadCloudKey, maskKey, saveCloudKey } from "../src/cloudKey";
import type { StorageArea } from "../src/tokenStore";

/** In-memory chrome.storage.local stand-in; only the local area exists, no sync. */
function makeArea(initial: Record<string, unknown> = {}): StorageArea & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = { ...initial };
  return {
    data,
    async get(key: string) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items);
    },
    async remove(key: string) {
      delete data[key];
    },
  };
}

const KEY = "sk-ant-api03-SECRETVALUE1234";

describe("cloud key store", () => {
  it("returns null when no key is stored", async () => {
    expect(await loadCloudKey(makeArea())).toBeNull();
  });

  it("round-trips a saved key with the default base URL", async () => {
    const area = makeArea();
    await saveCloudKey(area, KEY);
    expect(await loadCloudKey(area)).toEqual({ apiKey: KEY, baseUrl: ANTHROPIC_BASE_URL });
  });

  it("keeps a base URL given at save time", async () => {
    const area = makeArea();
    await saveCloudKey(area, KEY, "https://proxy.example.org");
    expect(await loadCloudKey(area)).toEqual({ apiKey: KEY, baseUrl: "https://proxy.example.org" });
  });

  it("refuses a base URL that is not https and writes nothing", async () => {
    const area = makeArea();
    for (const badUrl of ["http://proxy.example.org", "not a url", "ftp://host.example"]) {
      await expect(saveCloudKey(area, KEY, badUrl)).rejects.toThrow("must be an https URL");
    }
    expect(area.data).toEqual({});
  });

  it("the thrown message on a refused save never carries the key", async () => {
    const area = makeArea();
    const failure = await saveCloudKey(area, KEY, "http://proxy.example.org").catch((e: unknown) => e);
    expect(String(failure)).not.toContain(KEY);
  });

  it("replaces an earlier key on save", async () => {
    const area = makeArea();
    await saveCloudKey(area, KEY);
    await saveCloudKey(area, "sk-ant-other-key-9999");
    expect((await loadCloudKey(area))?.apiKey).toBe("sk-ant-other-key-9999");
  });

  it("refuses to save an empty key and writes nothing", async () => {
    const area = makeArea();
    await expect(saveCloudKey(area, "")).rejects.toThrow("cloud key is empty");
    expect(area.data).toEqual({});
  });

  it("treats a malformed stored value as no key", async () => {
    expect(await loadCloudKey(makeArea({ cloudKey: { apiKey: 42, baseUrl: KEY } }))).toBeNull();
    expect(await loadCloudKey(makeArea({ cloudKey: "sk-ant-raw" }))).toBeNull();
  });

  it("clear removes the key and is safe when none is stored", async () => {
    const area = makeArea();
    await saveCloudKey(area, KEY);
    await clearCloudKey(area);
    expect(await loadCloudKey(area)).toBeNull();
    await expect(clearCloudKey(area)).resolves.toBeUndefined();
  });

  it("stores the key under the cloudKey name in the one area it is given", async () => {
    const area = makeArea();
    await saveCloudKey(area, KEY);
    expect(Object.keys(area.data)).toEqual(["cloudKey"]);
  });
});

describe("maskKey", () => {
  it("shows the first 7 and last 4 characters", () => {
    expect(maskKey(KEY)).toBe("sk-ant-...1234");
  });

  it("shows no part of a key of 11 characters or fewer", () => {
    expect(maskKey("sk-ant-abc")).toBe("***");
    expect(maskKey("")).toBe("***");
  });
});
