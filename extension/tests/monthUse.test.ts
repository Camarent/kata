import { describe, expect, it } from "vitest";
import { loadMonthUse, monthUseOf, type MonthUseLoad } from "../src/monthUse";
import { MONTH_LIMIT_KEY, MODEL_PRICES_KEY, type PriceEdits, type TokenRow } from "../src/prices";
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

/** $1.00 of input plus $0.24 of output on a priced model. */
const PRICED_ROW: TokenRow = { model: "claude-sonnet-5-6", input_tokens: 500_000, output_tokens: 24_000 };
/** 35k tokens on a model with no price. */
const UNPRICED_ROW: TokenRow = { model: "some-unpriced-model", input_tokens: 35_000, output_tokens: 0 };
const NO_EDITS: PriceEdits = {};

function load(rows: TokenRow[], limitUsd: number | null, prices: PriceEdits = NO_EDITS): MonthUseLoad {
  return { rows, prices, limitUsd };
}

describe("monthUseOf", () => {
  it("shows money and tokens side by side", () => {
    const use = monthUseOf(load([PRICED_ROW, UNPRICED_ROW], null));
    expect(use.line).toBe("$1.24 + 35k tokens this month");
  });

  it("warns only above the limit", () => {
    expect(monthUseOf(load([PRICED_ROW], 1.24)).over).toBe(false);
    expect(monthUseOf(load([PRICED_ROW], 1)).over).toBe(true);
  });

  it("no limit never warns", () => {
    expect(monthUseOf(load([PRICED_ROW], null)).over).toBe(false);
  });

  it("tokens alone never warn", () => {
    expect(monthUseOf(load([UNPRICED_ROW], 0.01)).over).toBe(false);
  });
});

describe("loadMonthUse", () => {
  it("a failed read shows no month use", async () => {
    const area = memoryArea();
    const use = await loadMonthUse(area, () => Promise.reject(new Error("server down")));
    expect(use).toBeNull();
  });

  it("an older server shows no month use", async () => {
    const area = memoryArea();
    // @ts-expect-error an older server answers with an object, not the list the type promises
    const use = await loadMonthUse(area, () => Promise.resolve({ error: "not found" }));
    expect(use).toBeNull();
  });

  it("a failed storage read shows no month use", async () => {
    const area = memoryArea();
    area.get = () => Promise.reject(new Error("storage gone"));
    const use = await loadMonthUse(area, () => Promise.resolve([PRICED_ROW]));
    expect(use).toBeNull();
  });

  it("reads the limit and the price edits from the storage area", async () => {
    const area = memoryArea();
    area.data.set(MONTH_LIMIT_KEY, 10);
    area.data.set(MODEL_PRICES_KEY, { "some-unpriced-model": { input: 2, output: 0 } });
    const loaded = await loadMonthUse(area, () => Promise.resolve([UNPRICED_ROW]));
    expect(loaded?.limitUsd).toBe(10);
    expect(monthUseOf(loaded ?? load([], null)).line).toBe("$0.07 this month");
  });
});
