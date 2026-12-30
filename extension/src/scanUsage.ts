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

/** Serialises the read-modify-writes of addScanUsage and saveLastScanUse: relay lanes and scans answer in parallel. */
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

/** Runs one read-modify-write after the writes queued before it; a failed write still reaches the caller. */
function serialised(task: () => Promise<void>): Promise<void> {
  const run = pendingAdd.then(task);
  // A failed write must not block the writes behind it; the failure still reaches the caller.
  pendingAdd = run.catch(() => undefined);
  return run;
}

/** Adds one answered model call: its reported tokens, or zero tokens when the engine reported no usage. */
export function addScanUsage(
  area: StorageArea,
  usage: NeutralUsage | null,
): Promise<void> {
  return serialised(async () => {
    const total = await loadScanUsage(area);
    await area.set({
      [SCAN_USAGE_STORAGE_KEY]: {
        calls: total.calls + 1,
        inputTokens: total.inputTokens + (usage?.input_tokens ?? 0),
        outputTokens: total.outputTokens + (usage?.output_tokens ?? 0),
      },
    });
  });
}

/** The calls and tokens between two reads of the totals. Never negative: a reset in between reads as zero. */
export function scanUsageSince(start: ScanUsage, end: ScanUsage): ScanUsage {
  return {
    calls: Math.max(0, end.calls - start.calls),
    inputTokens: Math.max(0, end.inputTokens - start.inputTokens),
    outputTokens: Math.max(0, end.outputTokens - start.outputTokens),
  };
}

/** One model's row of a scan job's usage: the calls it answered and the tokens they used. */
export interface ScanJobUsageRow {
  model: string;
  calls: number;
  input_tokens: number;
  output_tokens: number;
}

/** How a page's scan produced its use: a first scan, a rescan of the changed blocks, or a retry of one chunk. */
export type ScanUseKind = "scan" | "changes" | "retry";

/** The use one scan, rescan or part retry reports, with the page it belongs to. */
export interface ScanUseReport {
  pageKey: string;
  kind: ScanUseKind;
  rows: ScanJobUsageRow[];
}

/** The use of the last scan of a page: the page key, the kind of that scan and the rows by model. Holds no page text. */
export interface LastScanUse {
  pageKey: string;
  kind: Exclude<ScanUseKind, "retry">;
  rows: ScanJobUsageRow[];
}

/** Storage key holding the use of the last scan as one value. */
export const LAST_SCAN_USE_STORAGE_KEY = "kata.lastScanUse";

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isUsageRow(value: unknown): value is ScanJobUsageRow {
  return (
    isRecord(value) &&
    typeof value.model === "string" &&
    isCount(value.calls) &&
    isCount(value.input_tokens) &&
    isCount(value.output_tokens)
  );
}

/** A list of usage rows, copied to the row type; undefined when it is not a list or one row is malformed. */
function usageRowsOf(rows: unknown): ScanJobUsageRow[] | undefined {
  if (!Array.isArray(rows) || !rows.every(isUsageRow)) return undefined;
  return rows.map((row) => ({ model: row.model, calls: row.calls, input_tokens: row.input_tokens, output_tokens: row.output_tokens }));
}

/**
 * The usage rows a job output carries under `usage`; undefined when the output has no list or a malformed one,
 * so a job without usage never reads as zero tokens.
 */
export function readJobUsage(out: Record<string, unknown>): ScanJobUsageRow[] | undefined {
  return usageRowsOf(out.usage);
}

/** The rows of several lists summed by model, each model once in the order it first appears. */
export function sumUsageRows(lists: readonly (readonly ScanJobUsageRow[])[]): ScanJobUsageRow[] {
  const byModel = new Map<string, ScanJobUsageRow>();
  for (const row of lists.flat()) {
    const sum = byModel.get(row.model);
    if (sum === undefined) {
      byModel.set(row.model, { ...row });
    } else {
      sum.calls += row.calls;
      sum.input_tokens += row.input_tokens;
      sum.output_tokens += row.output_tokens;
    }
  }
  return [...byModel.values()];
}

/** The stored use of the last scan, or undefined when none is stored or the stored value is malformed. */
export async function loadLastScanUse(area: StorageArea): Promise<LastScanUse | undefined> {
  const items = await area.get(LAST_SCAN_USE_STORAGE_KEY);
  const value: unknown = items[LAST_SCAN_USE_STORAGE_KEY];
  if (!isRecord(value) || typeof value.pageKey !== "string") return undefined;
  if (value.kind !== "scan" && value.kind !== "changes") return undefined;
  const rows = usageRowsOf(value.rows);
  if (rows === undefined) return undefined;
  return { pageKey: value.pageKey, kind: value.kind, rows };
}

/**
 * Saves the use of one scan or rescan as the last scan. A part retry adds its rows to the stored record of its
 * page; with no record of that page, the retry is not saved, since a partial count would replace another page's record.
 */
export function saveLastScanUse(area: StorageArea, report: ScanUseReport): Promise<void> {
  return serialised(async () => {
    const stored = await loadLastScanUse(area);
    if (report.kind !== "retry") {
      await area.set({ [LAST_SCAN_USE_STORAGE_KEY]: { pageKey: report.pageKey, kind: report.kind, rows: report.rows } });
      return;
    }
    if (stored?.pageKey !== report.pageKey) return;
    const record: LastScanUse = { pageKey: stored.pageKey, kind: stored.kind, rows: sumUsageRows([stored.rows, report.rows]) };
    await area.set({ [LAST_SCAN_USE_STORAGE_KEY]: record });
  });
}
