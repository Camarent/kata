import { describe, expect, it } from "vitest";
import {
  costOf,
  loadModelPrices,
  loadMonthLimit,
  moneyText,
  priceOf,
  saveModelPrice,
  saveMonthLimit,
  SHIPPED_PRICES,
  tokensText,
  type PriceEdits,
} from "../src/prices";
import type { StorageArea } from "../src/tokenStore";

/** An in-memory storage area: a real StorageArea without the browser. */
function memoryArea(): StorageArea & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    async get(key: string) {
      return data.has(key) ? { [key]: data.get(key) } : {};
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    },
    async remove(key: string) {
      data.delete(key);
    },
  };
}

const NO_EDITS: PriceEdits = {};

describe("shipped prices", () => {
  it("ships exactly the five listed prices", () => {
    expect(SHIPPED_PRICES).toEqual({
      "claude-fable-5-2": { input: 8, output: 40 },
      "claude-opus-5-6": { input: 4, output: 20 },
      "claude-sonnet-5-6": { input: 2, output: 10 },
      "claude-haiku-5-5": { input: 0.1, output: 0.5 },
      "claude-haiku-4-5": { input: 1, output: 5 },
    });
  });

  it("an edited price wins", () => {
    const edits: PriceEdits = { "claude-sonnet-5-6": { input: 3, output: 15 } };
    expect(priceOf("claude-sonnet-5-6", edits)).toEqual({ input: 3, output: 15 });
  });

  it("a dated id uses its base price", () => {
    expect(priceOf("claude-haiku-4-5-20251001", NO_EDITS)).toEqual({ input: 1, output: 5 });
  });

  it("a model outside the table has no price", () => {
    expect(priceOf("some-other-model", NO_EDITS)).toBeNull();
    expect(priceOf("claude-haiku-4-5-2025", NO_EDITS)).toBeNull();
  });

  it("splits priced and unpriced models", () => {
    const rows = [
      { model: "claude-sonnet-5-6", input_tokens: 1_000_000, output_tokens: 500_000 },
      { model: "unknown-model", input_tokens: 2_000, output_tokens: 3_000 },
    ];
    const cost = costOf(rows, NO_EDITS);
    expect(cost.usd).toBeCloseTo(2 + 5, 10);
    expect(cost.unpricedTokens).toBe(5_000);
    const unpriced = rows.slice(1);
    expect(costOf(unpriced, NO_EDITS)).toEqual({ usd: null, unpricedTokens: 5_000 });
  });

  it("formats money and tokens", () => {
    expect(moneyText(1.24)).toBe("$1.24");
    expect(moneyText(0.004)).toBe("less than $0.01");
    expect(moneyText(0)).toBe("$0.00");
    expect(tokensText(35_000)).toBe("35k tokens");
    expect(tokensText(640)).toBe("640 tokens");
  });

  it("rejects a negative price and a zero limit", async () => {
    const area = memoryArea();
    await expect(
      saveModelPrice(area, "claude-sonnet-5-6", { input: -1, output: 10 }),
    ).rejects.toThrow();
    await expect(
      saveModelPrice(area, "claude-sonnet-5-6", { input: 2, output: Infinity }),
    ).rejects.toThrow();
    await expect(saveMonthLimit(area, 0)).rejects.toThrow();
    expect(area.data.size).toBe(0);
  });

  it("an unset limit reads as none", async () => {
    const area = memoryArea();
    expect(await loadMonthLimit(area)).toBeNull();
    await saveMonthLimit(area, 5);
    expect(await loadMonthLimit(area)).toBe(5);
    area.data.set("kata.monthLimitUsd", -3);
    expect(await loadMonthLimit(area)).toBeNull();
  });

  it("saves a price edit and ignores malformed stored entries on read", async () => {
    const area = memoryArea();
    await saveModelPrice(area, "claude-sonnet-5-6", { input: 3, output: 15 });
    area.data.set("kata.modelPrices", {
      ...(area.data.get("kata.modelPrices") as object),
      broken: { input: "x", output: 1 },
    });
    expect(await loadModelPrices(area)).toEqual({
      "claude-sonnet-5-6": { input: 3, output: 15 },
    });
  });
});
