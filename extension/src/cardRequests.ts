import type { PageCounts } from "./ui/card/cardMain";
import type { ScanStatus } from "./ui/card/cardScan";
import type { SummaryStatus } from "./ui/card/cardSummary";
import type { ConceptScanError, ConceptScanResult } from "./conceptScan";
import type { MiniQuestion, SummaryReply } from "./coreClientTypes";
import type { PanelReply } from "./messages";

/** The part of the card runtime the requests need: send one message to the background script. */
export interface RequestRuntime {
  sendMessage(message: unknown): Promise<unknown>;
}

/** Counts concepts of a scan result by state; a concept with no id is counted once per mention. */
export function countConcepts(result: ConceptScanResult): PageCounts {
  const counts: PageCounts = { new: 0, learning: 0, known: 0 };
  for (const block of result.blocks) {
    if (block.skipped) continue;
    for (const concept of block.concepts) counts[concept.state] += 1;
  }
  return counts;
}

/** Labels of the new concepts of a scan result, distinct, in page order. */
export function newConceptLabels(result: ConceptScanResult): string[] {
  const labels: string[] = [];
  for (const block of result.blocks) {
    if (block.skipped) continue;
    for (const concept of block.concepts) {
      if (concept.state === "new" && !labels.includes(concept.label)) labels.push(concept.label);
    }
  }
  return labels;
}

/** Runs the concept scan through the background script and maps its reply to a card status. */
export async function requestScan(
  runtime: RequestRuntime,
): Promise<ScanStatus & { counts?: PageCounts; topGaps?: string[] }> {
  let reply: PanelReply;
  try {
    reply = (await runtime.sendMessage({ type: "panel:scanConcepts" })) as PanelReply;
  } catch {
    return { kind: "serverDown" };
  }
  if (!reply || !reply.ok || reply.data == null) return { kind: "error" };
  const data = reply.data as ConceptScanResult | ConceptScanError;
  if ("error" in data) return { kind: "error" };
  // No chunk extracted and at least one failed (job failed or timed out): the scan failed, not an empty page.
  const states = (data.chunks ?? []).map((chunk) => chunk.state);
  if (states.includes("failed") && !states.includes("done")) return { kind: "error" };
  const counts = countConcepts(data);
  if (counts.new + counts.learning + counts.known === 0) return { kind: "empty" };
  return { kind: "done", counts, topGaps: newConceptLabels(data) };
}

/**
 * Asks the background script for the page summary (`panel:requestSummary`) and maps the reply to a
 * card status. A queued job (`{ id }`) shows the loading text: the card does not poll the job, so the
 * user opens the summary again to get the result.
 */
export async function requestSummary(runtime: RequestRuntime, url: string, text: string): Promise<SummaryStatus> {
  let reply: PanelReply;
  try {
    reply = (await runtime.sendMessage({ type: "panel:requestSummary", url, text })) as PanelReply;
  } catch {
    return { kind: "error" };
  }
  if (!reply || !reply.ok || reply.data == null) return { kind: "error" };
  const data = reply.data as SummaryReply;
  if ("id" in data) return { kind: "queued" };
  return { kind: "ready", text: data.summary, topics: [] };
}

/**
 * Asks the background script for the mini quiz (`panel:miniQuiz`, core `GET /quiz/mini`) and returns
 * its questions, or null when the background refused or did not answer with a list.
 */
export async function requestMiniQuiz(runtime: RequestRuntime): Promise<MiniQuestion[] | null> {
  let reply: PanelReply;
  try {
    reply = (await runtime.sendMessage({ type: "panel:miniQuiz" })) as PanelReply;
  } catch {
    return null;
  }
  if (!reply || !reply.ok || !Array.isArray(reply.data)) return null;
  return reply.data as MiniQuestion[];
}
