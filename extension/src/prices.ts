/**
 * Model prices and the money and token figures built from them. The one place that turns model use into USD or tokens.
 * Prices are USD per million tokens. The person's edits and the monthly limit live under `kata.modelPrices` and
 * `kata.monthLimitUsd` in the storage area the caller passes in.
 */

import type { AddonModelUsage } from "./coreClientUsage";
import type { StorageArea } from "./tokenStore";

/** USD per million tokens, input and output. */
export interface ModelPrice {
  input: number;
  output: number;
}

/** The person's price edits, by exact model id. */
export type PriceEdits = Readonly<Record<string, ModelPrice>>;

/** Date SHIPPED_PRICES was read. */
export const PRICES_READ_ON = "2026-12-29";

/**
 * Shipped prices, read on PRICES_READ_ON. These are the prices for prompts up to 100,000 tokens,
 * and a scan never sends more than that. No other model is in this table.
 */
export const SHIPPED_PRICES = {
  "claude-fable-5-2": { input: 8, output: 40 },
  "claude-opus-5-6": { input: 4, output: 20 },
  "claude-sonnet-5-6": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-haiku-4-5": { input: 1, output: 5 },
} as const satisfies Record<string, ModelPrice>;

export const MODEL_PRICES_KEY = "kata.modelPrices";
export const MONTH_LIMIT_KEY = "kata.monthLimitUsd";

/** A dated id such as `claude-haiku-4-5-20251001`: the base id plus a trailing hyphen and eight digits. */
const DATED_SUFFIX = /-\d{8}$/;

function shippedPrice(model: string): ModelPrice | undefined {
  return Object.hasOwn(SHIPPED_PRICES, model)
    ? SHIPPED_PRICES[model as keyof typeof SHIPPED_PRICES]
    : undefined;
}

/** The price of one model id: the person's edit, else the shipped id, else the shipped base id of a dated id; none otherwise. */
export function priceOf(model: string, edits: PriceEdits): ModelPrice | null {
  if (Object.hasOwn(edits, model)) return edits[model] ?? null;
  return shippedPrice(model) ?? shippedPrice(model.replace(DATED_SUFFIX, "")) ?? null;
}

/** A row of token use per model, as the usage routes return it. */
export type TokenRow = Pick<AddonModelUsage, "model" | "input_tokens" | "output_tokens">;

/** The cost of a set of rows: `usd` over the priced rows (null when none is priced), `unpricedTokens` over the rest. */
export interface CostOf {
  usd: number | null;
  unpricedTokens: number;
}

/** Splits rows into their USD cost (priced models) and the token sum of the models that have no price. */
export function costOf(rows: readonly TokenRow[], edits: PriceEdits): CostOf {
  let usd: number | null = null;
  let unpricedTokens = 0;
  for (const row of rows) {
    const price = priceOf(row.model, edits);
    if (price === null) {
      unpricedTokens += row.input_tokens + row.output_tokens;
      continue;
    }
    usd = (usd ?? 0) + (row.input_tokens * price.input + row.output_tokens * price.output) / 1_000_000;
  }
  return { usd, unpricedTokens };
}

/** `$1.24`, or `less than $0.01` for a smaller sum above zero. */
export function moneyText(usd: number): string {
  if (usd > 0 && usd < 0.01) return "less than $0.01";
  return `$${usd.toFixed(2)}`;
}

/** `35k tokens`; sums under one thousand stay exact. */
export function tokensText(tokens: number): string {
  if (tokens < 1000) return `${tokens} tokens`;
  return `${Math.round(tokens / 1000)}k tokens`;
}

function isValidPrice(value: unknown): value is ModelPrice {
  if (typeof value !== "object" || value === null) return false;
  const { input, output } = value as Record<string, unknown>;
  return isNonNegativeNumber(input) && isNonNegativeNumber(output);
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** The person's price edits. Malformed entries are skipped. */
export async function loadModelPrices(area: StorageArea): Promise<PriceEdits> {
  const stored = (await area.get(MODEL_PRICES_KEY))[MODEL_PRICES_KEY];
  if (typeof stored !== "object" || stored === null) return {};
  const edits: Record<string, ModelPrice> = {};
  for (const [model, price] of Object.entries(stored)) {
    if (isValidPrice(price)) edits[model] = { input: price.input, output: price.output };
  }
  return edits;
}

/** Sets one price edit. A negative, infinite or malformed price is refused and nothing is written. */
export async function saveModelPrice(area: StorageArea, model: string, price: ModelPrice): Promise<void> {
  if (!isValidPrice(price)) {
    throw new Error(`price of ${model} must be a finite number of USD per million tokens, zero or more`);
  }
  const edits = await loadModelPrices(area);
  await area.set({ [MODEL_PRICES_KEY]: { ...edits, [model]: { input: price.input, output: price.output } } });
}

/** Removes one of the person's price edits, so the shipped price of the model shows again. A model with no edit is left as it is. */
export async function removeModelPrice(area: StorageArea, model: string): Promise<void> {
  const edits: Record<string, ModelPrice> = { ...(await loadModelPrices(area)) };
  delete edits[model];
  await area.set({ [MODEL_PRICES_KEY]: edits });
}

/** The monthly limit in USD, or null when none is set. A malformed or non-positive stored value reads as none. */
export async function loadMonthLimit(area: StorageArea): Promise<number | null> {
  const stored = (await area.get(MONTH_LIMIT_KEY))[MONTH_LIMIT_KEY];
  if (typeof stored !== "number" || !Number.isFinite(stored) || stored <= 0) return null;
  return stored;
}

/** Sets the monthly limit in USD above zero, or null for none. Any other value is refused and nothing is written. */
export async function saveMonthLimit(area: StorageArea, limitUsd: number | null): Promise<void> {
  if (limitUsd !== null && (!Number.isFinite(limitUsd) || limitUsd <= 0)) {
    throw new Error(`monthly limit must be a finite USD amount above zero, or none; got ${limitUsd}`);
  }
  await area.set({ [MONTH_LIMIT_KEY]: limitUsd });
}
