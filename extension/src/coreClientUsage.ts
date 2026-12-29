/**
 * Core client call for the add-on usage of today: `GET /usage`. Only the add-on rows are read here;
 * the server-key totals in the same reply stay with the caller that needs them.
 */

import type { CoreClient } from "./coreClient";

/** One add-on model row of `GET /usage`: the tokens and calls the add-on spent today, per model. */
export interface AddonModelUsage {
  model: string;
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
  calls: number;
}

/** `GET /usage`: today's add-on rows, one per model. Empty when the add-on spent nothing today. */
export async function getAddonUsage(client: CoreClient): Promise<AddonModelUsage[]> {
  const reply = await client.request("GET /usage", {});
  return reply.addon ?? [];
}

/** `GET /usage/month`: the add-on rows of the current month (UTC), one per model. Empty when nothing is recorded this month. */
export async function getMonthUsage(client: CoreClient): Promise<AddonModelUsage[]> {
  const reply = await client.request("GET /usage/month", {});
  return reply.addon ?? [];
}
