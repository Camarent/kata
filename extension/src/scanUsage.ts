/**
 * Running model-call and token totals of the add-on, kept in local storage. A scan takes the totals
 * before and after it and shows the difference. Only counts and token numbers are stored: no key, no prompt.
 */

import { isRecord, type NeutralUsage } from "./neutral";
import type { StorageArea } from "./tokenStore";

/** Calls answered and tokens they used, summed over a span of time. */
export interface ScanUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

/** Storage key holding the running totals as one value. */
export const SCAN_USAGE_STORAGE_KEY = "scanUsage";

/** Serialises the read-modify-write of addScanUsage: relay lanes answer in parallel. */
// shortcut: one promise chain for every storage area in this process; a second add-on profile would share it. Upgrade: a per-area lock when two areas run at once.
let pendingAdd: Promise<void> = Promise.resolve();

function isScanUsage(value: unknown): value is ScanUsage {
  return (
    isRecord(value) &&
    typeof value.calls === "number" &&
    typeof value.inputTokens === "number" &&
    typeof value.outputTokens === "number"
  );
}

/** The stored running totals, or zeros when none is stored or the stored value is malformed. */
export async function loadScanUsage(area: StorageArea): Promise<ScanUsage> {
  const items = await area.get(SCAN_USAGE_STORAGE_KEY);
  const value: unknown = items[SCAN_USAGE_STORAGE_KEY];
  if (!isScanUsage(value)) return { calls: 0, inputTokens: 0, outputTokens: 0 };
  return {
    calls: value.calls,
    inputTokens: value.inputTokens,
    outputTokens: value.outputTokens,
  };
}

/** Adds one answered model call: its reported tokens, or zero tokens when the engine reported no usage. */
export function addScanUsage(
  area: StorageArea,
  usage: NeutralUsage | null,
): Promise<void> {
  const add = pendingAdd.then(async () => {
    const total = await loadScanUsage(area);
    await area.set({
      [SCAN_USAGE_STORAGE_KEY]: {
        calls: total.calls + 1,
        inputTokens: total.inputTokens + (usage?.input_tokens ?? 0),
        outputTokens: total.outputTokens + (usage?.output_tokens ?? 0),
      },
    });
  });
  // A failed add must not block the adds behind it; the failure still reaches the caller.
  pendingAdd = add.catch(() => undefined);
  return add;
}

/** The calls and tokens between two reads of the totals. Never negative: a reset in between reads as zero. */
export function scanUsageSince(start: ScanUsage, end: ScanUsage): ScanUsage {
  return {
    calls: Math.max(0, end.calls - start.calls),
    inputTokens: Math.max(0, end.inputTokens - start.inputTokens),
    outputTokens: Math.max(0, end.outputTokens - start.outputTokens),
  };
}
