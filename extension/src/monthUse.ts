/**
 * The use of the current month for the header: the money of the priced models and the tokens of the others, and
 * whether the money is over the limit the person set. Tokens never count toward the limit.
 */

import { costOf, loadMonthLimit, loadModelPrices, moneyText, tokensText, type PriceEdits, type TokenRow } from "./prices";
import type { StorageArea } from "./tokenStore";

/** The month rows with the prices and the limit they are read with, as the panel state keeps them. */
export interface MonthUseLoad {
  rows: readonly TokenRow[];
  prices: PriceEdits;
  limitUsd: number | null;
}

/** The header line of the month use and whether the money is over the limit. */
export interface MonthUse {
  line: string;
  over: boolean;
  limitUsd: number | null;
}

/** The month's line: money of the priced models, tokens of the rest, both joined when both exist. */
export function monthUseOf(load: MonthUseLoad): MonthUse {
  const { usd, unpricedTokens } = costOf(load.rows, load.prices);
  const parts: string[] = [];
  if (usd !== null) parts.push(moneyText(usd));
  if (unpricedTokens > 0 || usd === null) parts.push(tokensText(unpricedTokens));
  const over = usd !== null && load.limitUsd !== null && usd > load.limitUsd;
  return { line: `${parts.join(" + ")} this month`, over, limitUsd: load.limitUsd };
}

/**
 * Reads the month rows with fetchRows, then the prices and the limit from area. A failed read returns null:
 * the header then shows no month use.
 */
export async function loadMonthUse(
  area: StorageArea,
  fetchRows: () => Promise<readonly TokenRow[] | undefined>,
): Promise<MonthUseLoad | null> {
  try {
    const rows = await fetchRows();
    // An older server answers without the month rows, or with a reply that is not a list: no list is no month use.
    if (!Array.isArray(rows)) return null;
    return { rows, prices: await loadModelPrices(area), limitUsd: await loadMonthLimit(area) };
  } catch {
    return null;
  }
}
