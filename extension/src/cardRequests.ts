import type { PageCounts } from "./ui/card/cardMain";
import type { ScanStatus } from "./ui/card/cardScan";
import type { SummaryStatus } from "./ui/card/cardSummary";
import type { ConceptScanError, ConceptScanResult } from "./conceptScan";
import type { MiniQuizAnswerOut } from "./coreClientTracks";
import type { MiniQuestion } from "./coreClientTypes";
import type { SummaryAnswer } from "./backgroundBackendTypes";
import type { PanelMessage, PanelReply } from "./messages";
import type { StudyConversationOut, StudyDailyAnswerOut, StudyDailyOut } from "./coreClientStudyFront";
import type { StudyExplainQueuedOut, StudyExplainResultOut, StudyGradeOut, StudyQuizAnswerOut, StudyQuizOut } from "./coreClientStudy";
import type { AssistantApi } from "./ui/card/cardAssistant";
import type { DailyApi } from "./ui/card/cardDaily";
import type { CalibrationApi } from "./ui/card/cardCalibrate";
import type { StudyCalibrationOut } from "./coreClientStudy";
import type { GraphConceptOut } from "./coreClientGraph";
import type { StudyConceptMatch } from "./studyConcept";
import { isPageRefusal } from "./ui/failureMessages";

/** The part of the card runtime the requests need: send one message to the background script. */
export interface RequestRuntime {
  sendMessage(message: unknown): Promise<unknown>;
}

/** Counts concepts of a scan result by state; a concept with no id is counted once per mention. */
function countConcepts(result: ConceptScanResult): PageCounts {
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

/** A scan that the user stopped: the card goes back to its start state, with no error. */
export interface ScanStopped {
  kind: "cancelled";
}

/** Runs the concept scan through the background script and maps its reply to a card status. */
export async function requestScan(
  runtime: RequestRuntime,
): Promise<(ScanStatus & { counts?: PageCounts; topGaps?: string[]; conceptNames?: string[] }) | ScanStopped> {
  let reply: PanelReply;
  try {
    reply = (await runtime.sendMessage({ type: "panel:scanConcepts" })) as PanelReply;
  } catch {
    return { kind: "serverDown" };
  }
  if (!reply || !reply.ok || reply.data == null) return { kind: "error" };
  const data = reply.data as ConceptScanResult | ConceptScanError;
  if ("error" in data) {
    if (data.cancelled === true) return { kind: "cancelled" };
    // A refused page carries its refusal code: the card names the reason, as the panel does.
    if (data.code !== undefined && isPageRefusal(data.code)) return { kind: "refused", refusal: data.code };
    return { kind: "error" };
  }
  // No chunk extracted and at least one failed (job failed or timed out): the scan failed, not an empty page.
  const states = (data.chunks ?? []).map((chunk) => chunk.state);
  if (states.includes("failed") && !states.includes("done")) return { kind: "error" };
  const counts = countConcepts(data);
  if (counts.new + counts.learning + counts.known === 0) return { kind: "empty" };
  return { kind: "done", counts, topGaps: newConceptLabels(data), conceptNames: pageConceptNames(data) };
}

/**
 * Asks the background script for the page summary (`panel:requestSummary`) and maps the reply to a card
 * status. The background script waits for a queued job, so the reply is the summary or a failure; a
 * failure with a reason keeps its code, and the card names it.
 */
export async function requestSummary(runtime: RequestRuntime, url: string, text: string): Promise<SummaryStatus> {
  let reply: PanelReply;
  try {
    reply = (await runtime.sendMessage({ type: "panel:requestSummary", url, text })) as PanelReply;
  } catch {
    return { kind: "error" };
  }
  if (!reply || !reply.ok || reply.data == null) return { kind: "error" };
  const data = reply.data as SummaryAnswer;
  if ("failed" in data) return data.reason === null ? { kind: "error" } : { kind: "error", code: data.reason };
  return { kind: "ready", text: data.summary, topics: [] };
}

/**
 * Asks the background script whether the page of `url` has a stored scan (`panel:storedScan`).
 * Null when the lookup failed (refused reply or no reply): the card then shows the error, not scan-first.
 */
export async function requestStoredScan(runtime: RequestRuntime, url: string): Promise<boolean | null> {
  let reply: PanelReply | undefined;
  try {
    reply = (await runtime.sendMessage({ type: "panel:storedScan", url })) as PanelReply | undefined;
  } catch {
    return null;
  }
  if (reply?.ok !== true) return null;
  return reply.data === true;
}

/** Error text of a background reply that carries no answer at all. */
const NO_REPLY_MESSAGE = "no reply from background";

/**
 * The assistant calls of the card screen, sent through the background script. A failed reply throws the
 * background's error text, so the screen shows it through the shared error text.
 */
export function assistantApi(runtime: RequestRuntime): AssistantApi {
  const send = async <T>(message: PanelMessage): Promise<T> => {
    const reply = (await runtime.sendMessage(message)) as PanelReply | undefined;
    if (reply?.ok !== true) throw new Error(reply?.ok === false ? reply.error : NO_REPLY_MESSAGE);
    return reply.data as T;
  };
  return {
    startStudyAssistant: (input) => send<StudyConversationOut>({ type: "panel:studyAssistantStart", input }),
    postStudyAssistantTurn: (conversationId, input) =>
      send<StudyConversationOut>({ type: "panel:studyAssistantTurn", conversationId, input }),
    getStudyAssistant: (conversationId) =>
      send<StudyConversationOut>({ type: "panel:studyAssistantRead", conversationId }),
    answerStudyQuizItem: (quizId, pos, input) =>
      send<StudyQuizAnswerOut>({ type: "panel:studyQuizAnswer", quizId, pos, input }),
    postStudyExplainBack: (input) => send<StudyExplainQueuedOut>({ type: "panel:studyExplainBack", input }),
    getStudyExplainBack: (jobId) => send<StudyExplainResultOut>({ type: "panel:studyExplainResult", jobId }),
    getGraphConcept: (conceptId) => send<GraphConceptOut>({ type: "panel:graphConcept", conceptId }),
    getStudyGrade: (jobId) => send<StudyGradeOut>({ type: "panel:studyGrade", jobId }),
    getStudyQuiz: (quizId) => send<StudyQuizOut>({ type: "panel:studyQuiz", quizId }),
  };
}

/**
 * The daily session calls of the card, sent through the background script. A failed reply throws the
 * background's error text, so the screen shows it through the shared error text.
 */
export function dailyApi(runtime: RequestRuntime): DailyApi {
  const send = async <T>(message: PanelMessage): Promise<T> => {
    const reply = (await runtime.sendMessage(message)) as PanelReply | undefined;
    if (reply?.ok !== true) throw new Error(reply?.ok === false ? reply.error : NO_REPLY_MESSAGE);
    return reply.data as T;
  };
  return {
    getStudyDaily: () => send<StudyDailyOut>({ type: "panel:studyDaily" }),
    answerStudyDailyItem: (pointId, input) => send<StudyDailyAnswerOut>({ type: "panel:studyDailyAnswer", pointId, input }),
    getStudyGrade: (jobId) => send<StudyGradeOut>({ type: "panel:studyGrade", jobId }),
  };
}

/** The calibration calls of the card's Calibrate view, sent through the background script. */
export function calibrationApi(runtime: RequestRuntime): CalibrationApi {
  const send = async (message: PanelMessage): Promise<StudyCalibrationOut> => {
    const reply = (await runtime.sendMessage(message)) as PanelReply | undefined;
    if (reply?.ok !== true) throw new Error(reply?.ok === false ? reply.error : NO_REPLY_MESSAGE);
    return reply.data as StudyCalibrationOut;
  };
  return {
    startStudyCalibration: (input) => send({ type: "panel:studyCalibrationStart", input }),
    answerStudyCalibration: (runId, input) => send({ type: "panel:studyCalibrationAnswer", runId, input }),
  };
}

/**
 * Names of the page concept a scan result's study buttons act on: the label of the first new concept with a
 * core id, else of the first concept with an id, then the labels of its also-known-as merges. Empty when the
 * scan has no such concept. The core matches
 * these names against the page's stored graph (requestStudyConcept), so no page concept id is sent.
 */
export function pageConceptNames(result: ConceptScanResult): string[] {
  const found = result.blocks
    .filter((block) => !block.skipped)
    .flatMap((block) => block.concepts)
    .filter((concept) => concept.conceptId !== null);
  const pick = found.find((concept) => concept.state === "new") ?? found[0];
  return pick === undefined
    ? []
    : [pick.label, ...(pick.alsoKnownAs ?? []).map((merge) => merge.label)];
}

/**
 * Asks the background script which study concept of the page the names match (`panel:studyConcept`). A
 * refused, failed or missing reply counts as no match, so the study buttons stay off.
 */
export async function requestStudyConcept(
  runtime: RequestRuntime,
  pageUrl: string,
  names: readonly string[],
): Promise<StudyConceptMatch> {
  let reply: PanelReply | undefined;
  try {
    reply = (await runtime.sendMessage({
      type: "panel:studyConcept",
      url: pageUrl,
      names: [...names],
    })) as PanelReply | undefined;
  } catch {
    return { status: "none" };
  }
  if (reply?.ok !== true) return { status: "none" };
  return reply.data as StudyConceptMatch;
}

/**
 * Asks the background script for the mini quiz of one page address (`panel:miniQuiz` with a page
 * scope, core `GET /quiz/mini`) and returns its questions, or null when the background refused or did
 * not answer with a list.
 */
export async function requestMiniQuiz(runtime: RequestRuntime, pageUrl: string): Promise<MiniQuestion[] | null> {
  let reply: PanelReply;
  try {
    reply = (await runtime.sendMessage({
      type: "panel:miniQuiz",
      scope: { kind: "page", pageUrl },
    })) as PanelReply;
  } catch {
    return null;
  }
  if (!reply || !reply.ok || !Array.isArray(reply.data)) return null;
  return reply.data as MiniQuestion[];
}

/**
 * Sends one mini quiz choice (`panel:miniQuizAnswer`) and returns the checked answer. Throws when the
 * send failed or the background refused, so the caller shows the failure and lets the choice be made again.
 */
export async function requestMiniQuizAnswer(
  runtime: RequestRuntime,
  questionId: number,
  choice: number,
): Promise<MiniQuizAnswerOut> {
  const reply = (await runtime.sendMessage({
    type: "panel:miniQuizAnswer",
    questionId,
    choice,
  })) as PanelReply;
  if (!reply || !reply.ok) throw new Error("panel:miniQuizAnswer refused");
  return reply.data as MiniQuizAnswerOut;
}

/**
 * Marks one concept known (`panel:setConcept`, state known). Throws when the background refused, so the
 * caller says the mark did not happen.
 */
export async function requestMarkKnown(runtime: RequestRuntime, conceptId: number): Promise<void> {
  const reply = (await runtime.sendMessage({
    type: "panel:setConcept",
    conceptId,
    state: "known",
  })) as PanelReply;
  if (!reply || !reply.ok) throw new Error("panel:setConcept refused");
}
