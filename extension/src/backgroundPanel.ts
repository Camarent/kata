import { currentScanIds, runningScanCancels, type Backend } from "./backgroundBackend";
import type { ConceptScanError } from "./conceptScan";
import { SCAN_CANCELLED } from "./config";
import { CoreHttpError } from "./coreClient";
import type { PanelMessage, PanelReply, ScanCancelData } from "./messages";

/** One panel message handler: the backend call for one message type, with its reply. */
type PanelHandler<T extends PanelMessage["type"]> = (
  backend: Backend,
  message: Extract<PanelMessage, { type: T }>,
) => Promise<PanelReply>;

/**
 * Runs a backend call that may refuse with a Core HTTP error; the refusal becomes the reply with
 * its status and code. A call that returns a value puts it in the reply as `data`.
 */
async function refusable(call: () => Promise<unknown>): Promise<PanelReply> {
  try {
    const data = await call();
    return data === undefined ? { ok: true } : { ok: true, data };
  } catch (err) {
    if (err instanceof CoreHttpError) return { ok: false, error: err.message, status: err.status, code: err.code, detail: err.detail };
    throw err;
  }
}

/** What a scan race ends with: the scan's data, or the cancel's error data (`cancelled` set). */
type CancelledOutcome = { cancelled: true; data: ConceptScanError };

/**
 * Runs one concept scan. A `panel:scanCancel` while it runs aborts the backend scan (no further job
 * poll starts) and ends the reply at once: `cancelled: true` with the `SCAN_CANCELLED` error as its data.
 */
async function runCancellableScan<T>(
  scan: (signal: AbortSignal) => Promise<T | ConceptScanError>,
): Promise<PanelReply> {
  const controller = new AbortController();
  let resolveCancelled: (outcome: CancelledOutcome) => void = () => undefined;
  const cancelled = new Promise<CancelledOutcome>((resolve) => {
    resolveCancelled = resolve;
  });
  const cancel = (): void => {
    controller.abort();
    resolveCancelled({ cancelled: true, data: { error: SCAN_CANCELLED } });
  };
  runningScanCancels.add(cancel);
  try {
    const finished = scan(controller.signal).then((data) => ({ cancelled: false as const, data }));
    const outcome = await Promise.race([finished, cancelled]);
    return outcome.cancelled
      ? { ok: true, data: outcome.data, cancelled: true }
      : { ok: true, data: outcome.data };
  } finally {
    runningScanCancels.delete(cancel);
  }
}

/** One handler per panel message type; its keys are the message types `isPanelMessage` accepts. */
const PANEL_HANDLERS: { [T in PanelMessage["type"]]: PanelHandler<T> } = {
  "panel:signIn": async (backend, message) => {
    await backend.signIn(message.input);
    return { ok: true };
  },
  "panel:disconnect": async (backend) => {
    await backend.disconnect();
    return { ok: true };
  },
  "panel:scan": async (backend) => ({ ok: true, data: await backend.scan() }),
  "panel:scanConcepts": (backend) => runCancellableScan((signal) => backend.scanConcepts(signal)),
  "panel:scanChangedParts": (backend) => runCancellableScan((signal) => backend.scanChangedParts(signal)),
  "panel:scanRetryChunk": async (backend, message) => {
    if (typeof message.chunkId !== "number") return { ok: false, error: "chunk id is not a number" };
    return runCancellableScan((signal) => backend.retryScanChunk(message.chunkId, signal));
  },
  "panel:addCurrentSite": async (backend, message) => {
    if (typeof message.origin !== "string") return { ok: false, error: "origin is not a string" };
    try {
      await backend.addCurrentSite(message.origin);
      return { ok: true };
    } catch (err) {
      // A page with no usable URL (no tab, or not an http page) refuses the add; the panel shows the reason.
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  "panel:pagePick": async (backend) => {
    try {
      return { ok: true, data: await backend.pagePick() };
    } catch (err) {
      // No active tab, no text blocks or a failed page message: the add-source screen shows the reason.
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  "panel:scanPage": async (backend) => {
    try {
      return { ok: true, data: await backend.scanPage() };
    } catch (err) {
      // No active tab, no URL or no page blocks: the panel then queues no graph job.
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  },
  "panel:scanCancel": async () => {
    // The reply names the runs that were reporting, so the panel holds their late events as stopped.
    const scanIds = currentScanIds();
    for (const cancel of runningScanCancels) cancel();
    const data: ScanCancelData = { scanIds };
    return { ok: true, ...(scanIds.length === 0 ? {} : { data }) };
  },
  "panel:chooseConcept": async (backend, message) => {
    await backend.chooseConcept(message.topicId, message.word, message.conceptId);
    return { ok: true };
  },
  "panel:reassignConcept": async (backend, message) => {
    await backend.reassignConcept(message.topicId, message.word, message.fromConceptId, message.toConceptId);
    return { ok: true };
  },
  "panel:undoConceptMerge": async (backend, message) => {
    await backend.undoConceptMerge(message.mergeId);
    return { ok: true };
  },
  "panel:topicOverview": async (backend, message) => ({ ok: true, data: await backend.topicOverview(message.topicId) }),
  "panel:storedScan": (backend, message) => refusable(() => backend.storedScan(message.url)),
  "panel:known": async (backend, message) => ({ ok: true, data: await backend.markKnown(message.topicId) }),
  "panel:review": async (backend, message) => ({ ok: true, data: await backend.review(message.choice) }),
  "panel:setConcept": async (backend, message) => {
    await backend.setConcept(message.conceptId, message.state);
    return { ok: true };
  },
  "panel:pending": async (backend) => ({ ok: true, data: await backend.pendingCount() }),
  "panel:flush": async (backend) => ({ ok: true, data: await backend.flush() }),
  "panel:courses": async (backend) => ({ ok: true, data: await backend.courses() }),
  "panel:openCourse": async (backend, message) => {
    await backend.openCourse(message.courseId);
    return { ok: true };
  },
  "panel:deleteCourse": async (backend, message) => {
    await backend.deleteCourse(message.courseId);
    return { ok: true };
  },
  "panel:courseConcepts": (backend, message) => refusable(() => backend.courseConcepts(message.courseId)),
  "panel:planPath": (backend, message) => refusable(() => backend.planPath(message.trackId, message.goalId)),
  "panel:path": (backend, message) => refusable(() => backend.getPath(message.courseId)),
  "panel:saveOutline": (backend, message) => refusable(() => backend.saveOutline(message.courseId, message.input)),
  "panel:startPath": (backend, message) => refusable(() => backend.startPath(message.courseId)),
  "panel:openLesson": (backend, message) => refusable(() => backend.openLesson(message.courseId, message.lessonId)),
  "panel:answerCheck": (backend, message) =>
    refusable(() => backend.answerCheck(message.courseId, message.lessonId, message.input)),
  "panel:createCourse": (backend, message) => refusable(() => backend.createCourse(message.title, message.listId)),
  "panel:regenerateCourse": (backend, message) => refusable(() => backend.regenerateCourse(message.courseId)),
  "panel:modelhost": async (backend, message) => ({ ok: true, data: await backend.modelhost(message.request) }),
  "panel:tracks": (backend, message) =>
    refusable(() => backend.tracks({ limit: message.limit, beforeId: message.beforeId })),
  "panel:getTrack": (backend, message) => refusable(() => backend.getTrack(message.trackId)),
  "panel:createTrack": (backend, message) => refusable(() => backend.createTrack(message.input)),
  "panel:patchTrack": (backend, message) => refusable(() => backend.patchTrack(message.trackId, message.patch)),
  "panel:deleteTrack": (backend, message) => refusable(() => backend.deleteTrack(message.trackId)),
  "panel:readTrackSource": (backend, message) =>
    refusable(() => backend.readTrackSource(message.trackId, message.body)),
  "panel:goals": (backend, message) => refusable(() => backend.goals(message.trackId)),
  "panel:createGoal": (backend, message) => refusable(() => backend.createGoal(message.trackId, message.input)),
  "panel:trackGoals": (backend, message) => refusable(() => backend.trackGoals(message.trackIds)),
  "panel:setGoalDeadline": (backend, message) =>
    refusable(() => backend.setGoalDeadline(message.trackId, message.goalId, message.deadline)),
  "panel:goalSources": (backend, message) => refusable(() => backend.goalSources(message.trackId, message.goalId)),
  "panel:addGoalSource": (backend, message) =>
    refusable(() => backend.addGoalSource(message.trackId, message.goalId, message.input)),
  "panel:createGoalList": (backend, message) =>
    refusable(() => backend.createGoalList(message.trackId, message.goalId, message.input)),
  "panel:addDecisionPoint": (backend, message) =>
    refusable(() => backend.addDecisionPoint(message.trackId, message.input)),
  "panel:addQuizSource": (backend, message) => refusable(() => backend.addQuizSource(message.url)),
  "panel:miniQuiz": (backend, message) => refusable(() => backend.miniQuiz(message.scope)),
  "panel:miniQuizAnswer": (backend, message) =>
    refusable(() => backend.miniQuizAnswer(message.questionId, message.choice)),
  "panel:studyDaily": (backend) => refusable(() => backend.studyDaily()),
  "panel:studyDailyAnswer": (backend, message) =>
    refusable(() => backend.studyDailyAnswer(message.pointId, message.input)),
  "panel:studyAssistantStart": (backend, message) => refusable(() => backend.studyAssistantStart(message.input)),
  "panel:studyCalibrationStart": (backend, message) => refusable(() => backend.studyCalibrationStart(message.input)),
  "panel:studyCalibrationAnswer": (backend, message) =>
    refusable(() => backend.studyCalibrationAnswer(message.runId, message.input)),
  "panel:studyAssistantTurn": (backend, message) =>
    refusable(() => backend.studyAssistantTurn(message.conversationId, message.input)),
  "panel:studyAssistantRead": (backend, message) => refusable(() => backend.studyAssistantRead(message.conversationId)),
  "panel:studyQuizAnswer": (backend, message) =>
    refusable(() => backend.studyQuizAnswer(message.quizId, message.pos, message.input)),
  "panel:studyQuiz": (backend, message) => refusable(() => backend.studyQuiz(message.quizId)),
  "panel:studyGrade": (backend, message) => refusable(() => backend.studyGrade(message.jobId)),
  "panel:studyAsk": (backend, message) => refusable(() => backend.studyAsk(message.jobId)),
  "panel:studyExplainBack": (backend, message) => refusable(() => backend.studyExplainBack(message.input)),
  "panel:studyExplainResult": (backend, message) => refusable(() => backend.studyExplainResult(message.jobId)),
  "panel:graphConcept": (backend, message) => refusable(() => backend.graphConcept(message.conceptId)),
  "panel:importExamResult": (backend, message) => refusable(() => backend.importExamResult(message.payload)),
  "panel:confirmExamResult": (backend, message) =>
    refusable(() => backend.confirmExamResult(message.resultId, message.conceptIds)),
  "panel:dismissExamResult": (backend, message) => refusable(() => backend.dismissExamResult(message.resultId)),
  "panel:examMode:start": (backend, message) => refusable(() => backend.examModeStart(message.siteHost)),
  "panel:examMode:end": (backend) => refusable(() => backend.examModeEnd()),
  "panel:examMode:state": (backend) => refusable(() => backend.examModeState()),
  "panel:examMode:saveResult": (backend, message) => refusable(() => backend.examModeSaveResult(message.input)),
  "panel:examMode:proposals": (backend) => refusable(() => backend.examModeProposals()),
  "panel:examMode:proposalsWhy": (backend) => refusable(() => backend.examModeProposalsWhy()),
  "panel:examMode:confirm": (backend, message) =>
    refusable(() => backend.examModeConfirm(message.key, message.topicId)),
  "panel:examMode:dismiss": (backend, message) => refusable(() => backend.examModeDismiss(message.key)),
  "panel:examMode:importStart": (backend, message) => refusable(() => backend.examModeImportStart(message.text)),
  "panel:examMode:importPreview": (backend, message) =>
    refusable(() => backend.examModeImportPreview(message.ticket)),
  "panel:examMode:importConfirm": (backend, message) =>
    refusable(() => backend.examModeImportConfirm(message.ticket, message.positions)),
  "panel:ignored": (backend) => refusable(() => backend.ignored()),
  "panel:cloudUsage": (backend) => refusable(() => backend.addonUsage()),
  "panel:monthUsage": (backend) => refusable(() => backend.monthUsage()),
  "panel:ignoreConcept": (backend, message) => refusable(() => backend.ignoreConcept(message.conceptId)),
  // Image concepts need a vision model (D33, D16), not built: the image menu has no concepts to act on yet.
  "panel:imageAction": async () => ({ ok: false, error: "image concepts are not available yet" }),
  "panel:deleteConcept": (backend, message) => refusable(() => backend.deleteConcept(message.conceptId)),
  "panel:unignoreConcept": (backend, message) => refusable(() => backend.unignoreConcept(message.conceptId)),
  "panel:markConceptViewed": (backend, message) => refusable(() => backend.markConceptViewed(message.conceptId)),
  "panel:listConceptAliases": (backend, message) => refusable(() => backend.listConceptAliases(message.conceptId)),
  "panel:addConceptAlias": (backend, message) =>
    refusable(() => backend.addConceptAlias(message.conceptId, message.alias)),
  "panel:requestSummary": (backend, message) => refusable(() => backend.requestSummary(message.url, message.text)),
  "panel:cachedSummary": (backend, message) => refusable(() => backend.cachedSummary(message.url, message.textSha256)),
  "panel:nextJoke": (backend) => refusable(() => backend.nextJoke()),
  "panel:listJokeSources": (backend) => refusable(() => backend.listJokeSources()),
  "panel:lists": (backend) => refusable(() => backend.listNamedLists()),
  "panel:createList": (backend, message) => refusable(() => backend.createNamedList(message.name)),
  "panel:listItems": (backend, message) => refusable(() => backend.listListItems(message.listId)),
  "panel:addToList": (backend, message) => refusable(() => backend.addToList(message.listName, message.conceptIds)),
  "panel:removeListItem": (backend, message) =>
    refusable(() => backend.removeConceptFromList(message.listId, message.conceptId)),
  "panel:deleteList": (backend, message) => refusable(() => backend.deleteNamedList(message.listId)),
  "panel:renameList": (backend, message) => refusable(() => backend.renameNamedList(message.listId, message.name)),
};

/** Routes one panel message to the backend and returns its reply. */
export async function handlePanelMessage(backend: Backend, message: PanelMessage): Promise<PanelReply> {
  const handler = PANEL_HANDLERS[message.type] as PanelHandler<PanelMessage["type"]>;
  return handler(backend, message);
}

/** True when `message` has one of the panel message shapes. */
export function isPanelMessage(message: unknown): message is PanelMessage {
  if (typeof message !== "object" || message === null) return false;
  const type = (message as { type?: unknown }).type;
  return typeof type === "string" && Object.keys(PANEL_HANDLERS).includes(type);
}
