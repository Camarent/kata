import { POLL_MS, SCAN_JOB_MAX_WAIT_MS } from "./config";
import type { CoreClient, ModelhostFailure } from "./coreClient";
import { CoreHttpError } from "./coreClientErrors";
import type { SummaryReply } from "./coreClientTypes";
import { readFailureDetail } from "./coreClientModelhost";
import { JobPollFailed, JobPollTimedOut, pollJob } from "./jobPoll";
import type { Backend, SummaryAnswer } from "./backgroundBackendTypes";
import * as sourceReadApi from "./coreClientSourceRead";
import * as trackApi from "./coreClientTracks";
import {
  answerStudyDailyItem,
  getStudyConversation,
  getStudyDaily,
  postStudyAssistantTurn,
  startStudyAssistant,
} from "./coreClientStudyFront";
import { answerStudyCalibration, answerStudyQuizItem, getStudyExplainBack, getStudyGrade, getStudyQuiz, pollStudyAsk, postStudyExplainBack, startStudyCalibration } from "./coreClientStudy";
import { getAddonUsage, getMonthUsage } from "./coreClientUsage";
import type { Session } from "./types";

/** What the track and library calls need from the backend: the signed-in session and its client. */
interface LibraryDeps {
  requireSession(): Promise<Session>;
  clientFor(session: Session): CoreClient;
}

/** The track, exam-result, library and joke methods of the Backend, built over the shared deps. */
type LibraryBackend = Pick<
  Backend,
  | "tracks"
  | "getTrack"
  | "createTrack"
  | "patchTrack"
  | "deleteTrack"
  | "readTrackSource"
  | "goals"
  | "createGoal"
  | "setGoalDeadline"
  | "trackGoals"
  | "goalSources"
  | "addGoalSource"
  | "createGoalList"
  | "addDecisionPoint"
  | "addQuizSource"
  | "miniQuiz"
  | "miniQuizAnswer"
  | "studyDaily"
  | "studyDailyAnswer"
  | "studyAssistantStart"
  | "studyAssistantTurn"
  | "studyAssistantRead"
  | "studyQuizAnswer"
  | "studyQuiz"
  | "studyGrade"
  | "studyAsk"
  | "studyExplainBack"
  | "studyExplainResult"
  | "graphConcept"
  | "studyCalibrationStart"
  | "studyCalibrationAnswer"
  | "importExamResult"
  | "confirmExamResult"
  | "dismissExamResult"
  | "ignored"
  | "addonUsage"
  | "monthUsage"
  | "ignoreConcept"
  | "deleteConcept"
  | "unignoreConcept"
  | "markConceptViewed"
  | "listConceptAliases"
  | "addConceptAlias"
  | "listNamedLists"
  | "createNamedList"
  | "listListItems"
  | "addToList"
  | "removeConceptFromList"
  | "deleteNamedList"
  | "renameNamedList"
  | "requestSummary"
  | "cachedSummary"
  | "nextJoke"
  | "listJokeSources"
>;

/** A failed summary, in the ModelhostFailure shape, with the code the core stored (or the local reason). */
function summaryFailure(reason: string | null, detail: ModelhostFailure["detail"] = []): ModelhostFailure {
  return { failed: true, reason, detail };
}

/** Posts a summary request. A 413 body is `too_large`; any other error is thrown to the caller. */
async function postSummary(client: CoreClient, url: string, text: string): Promise<SummaryReply | ModelhostFailure> {
  try {
    return await client.request("POST /summary", { body: { url, text } });
  } catch (err) {
    if (err instanceof CoreHttpError && err.status === 413) return summaryFailure("too_large");
    throw err;
  }
}

/**
 * The page summary: the cached one at once, or the queued job polled until it is done and then asked for
 * again to read the stored summary. A failed job gives its stored code and detail; a job still running at
 * the wait limit gives `relay_timeout`; a second queue answer gives `relay_timeout` too, with no new wait.
 */
async function summaryAnswer(client: CoreClient, url: string, text: string): Promise<SummaryAnswer> {
  const first = await postSummary(client, url, text);
  if ("failed" in first || !("id" in first)) return first;
  try {
    await pollJob(client, first.id, POLL_MS, SCAN_JOB_MAX_WAIT_MS);
  } catch (err) {
    if (err instanceof JobPollTimedOut) return summaryFailure("relay_timeout");
    if (err instanceof JobPollFailed) {
      const code = err.status.output?.error;
      return summaryFailure(typeof code === "string" ? code : null, readFailureDetail(err.status.output?.detail));
    }
    throw err;
  }
  const again = await postSummary(client, url, text);
  if ("failed" in again) return again;
  if ("id" in again) return summaryFailure("relay_timeout");
  return again;
}

/** Builds the track, exam-result, library and joke methods; each call signs in and then talks to the core. */
export function createLibraryBackend({ requireSession, clientFor }: LibraryDeps): LibraryBackend {
  return {
    async tracks(opts) {
      return trackApi.listTracks(clientFor(await requireSession()), opts);
    },

    async getTrack(trackId) {
      return trackApi.getTrack(clientFor(await requireSession()), trackId);
    },

    async createTrack(input) {
      return trackApi.createTrack(clientFor(await requireSession()), input);
    },

    async patchTrack(trackId, patch) {
      return trackApi.patchTrack(clientFor(await requireSession()), trackId, patch);
    },

    async deleteTrack(trackId) {
      await trackApi.deleteTrack(clientFor(await requireSession()), trackId);
    },

    async readTrackSource(trackId, body) {
      return sourceReadApi.readTrackSource(clientFor(await requireSession()), trackId, body);
    },

    async goals(trackId) {
      return trackApi.listGoals(clientFor(await requireSession()), trackId);
    },

    async createGoal(trackId, input) {
      return trackApi.createGoal(clientFor(await requireSession()), trackId, input);
    },

    async setGoalDeadline(trackId, goalId, deadline) {
      return trackApi.setGoalDeadline(clientFor(await requireSession()), trackId, goalId, deadline);
    },

    async trackGoals(trackIds) {
      return trackApi.listGoalsBatch(clientFor(await requireSession()), trackIds);
    },

    async goalSources(trackId, goalId) {
      return trackApi.listGoalSources(clientFor(await requireSession()), trackId, goalId);
    },

    async addGoalSource(trackId, goalId, input) {
      return trackApi.addGoalSource(clientFor(await requireSession()), trackId, goalId, input);
    },

    async createGoalList(trackId, goalId, input) {
      return trackApi.createGoalList(clientFor(await requireSession()), trackId, goalId, input);
    },

    async addDecisionPoint(trackId, input) {
      return trackApi.addDecisionPoint(clientFor(await requireSession()), trackId, input);
    },

    async addQuizSource(url) {
      return trackApi.addQuizSource(clientFor(await requireSession()), url);
    },

    async miniQuiz(scope) {
      return trackApi.miniQuiz(clientFor(await requireSession()), scope);
    },

    async miniQuizAnswer(questionId, choice) {
      return trackApi.miniQuizAnswer(clientFor(await requireSession()), questionId, choice);
    },

    async studyDaily() {
      return getStudyDaily(clientFor(await requireSession()));
    },

    async studyDailyAnswer(pointId, input) {
      return answerStudyDailyItem(clientFor(await requireSession()), pointId, input);
    },

    async studyAssistantStart(input) {
      return startStudyAssistant(clientFor(await requireSession()), input);
    },

    async studyAssistantTurn(conversationId, input) {
      return postStudyAssistantTurn(clientFor(await requireSession()), conversationId, input);
    },

    async studyAssistantRead(conversationId) {
      return getStudyConversation(clientFor(await requireSession()), conversationId);
    },

    async studyQuizAnswer(quizId, pos, input) {
      return answerStudyQuizItem(clientFor(await requireSession()), quizId, pos, input);
    },

    async studyQuiz(quizId) {
      return getStudyQuiz(clientFor(await requireSession()), quizId);
    },

    async studyGrade(jobId) {
      return getStudyGrade(clientFor(await requireSession()), jobId);
    },

    async studyAsk(jobId) {
      return pollStudyAsk(clientFor(await requireSession()), jobId);
    },

    async studyExplainBack(input) {
      return postStudyExplainBack(clientFor(await requireSession()), input);
    },

    async studyExplainResult(jobId) {
      return getStudyExplainBack(clientFor(await requireSession()), jobId);
    },

    async graphConcept(conceptId) {
      return clientFor(await requireSession()).graphConcept(conceptId);
    },

    async studyCalibrationStart(input) {
      return startStudyCalibration(clientFor(await requireSession()), input);
    },

    async studyCalibrationAnswer(runId, input) {
      return answerStudyCalibration(clientFor(await requireSession()), runId, input);
    },

    async importExamResult(payload) {
      return trackApi.importExamResult(clientFor(await requireSession()), payload);
    },

    async confirmExamResult(resultId, conceptIds) {
      return trackApi.confirmExamResult(clientFor(await requireSession()), resultId, conceptIds);
    },

    async dismissExamResult(resultId) {
      return trackApi.dismissExamResult(clientFor(await requireSession()), resultId);
    },

    async ignored() {
      return clientFor(await requireSession()).library.listIgnored();
    },

    async addonUsage() {
      return getAddonUsage(clientFor(await requireSession()));
    },

    async monthUsage() {
      return getMonthUsage(clientFor(await requireSession()));
    },

    async ignoreConcept(conceptId) {
      await clientFor(await requireSession()).library.ignoreConcept(conceptId);
    },

    async deleteConcept(conceptId) {
      await clientFor(await requireSession()).library.deleteConcept(conceptId);
    },

    async unignoreConcept(conceptId) {
      await clientFor(await requireSession()).library.unignoreConcept(conceptId);
    },

    async markConceptViewed(conceptId) {
      await clientFor(await requireSession()).library.markConceptViewed(conceptId);
    },

    async listConceptAliases(conceptId) {
      return clientFor(await requireSession()).library.listConceptAliases(conceptId);
    },

    async addConceptAlias(conceptId, alias) {
      return clientFor(await requireSession()).library.addConceptAlias(conceptId, alias);
    },

    async listNamedLists() {
      return clientFor(await requireSession()).library.listNamedLists();
    },

    async createNamedList(name) {
      return clientFor(await requireSession()).library.createNamedList(name);
    },

    async listListItems(listId) {
      return clientFor(await requireSession()).library.listListItems(listId);
    },

    async addToList(listName, conceptIds) {
      const client = clientFor(await requireSession());
      const list = (await client.library.listNamedLists()).find((named) => named.name === listName);
      if (list === undefined) throw new Error(`no list named ${listName}`);
      return client.library.addConceptsToList(list.id, conceptIds);
    },

    async removeConceptFromList(listId, conceptId) {
      return clientFor(await requireSession()).library.removeConceptFromList(listId, conceptId);
    },

    async deleteNamedList(listId) {
      return clientFor(await requireSession()).library.deleteNamedList(listId);
    },

    async renameNamedList(listId, name) {
      return clientFor(await requireSession()).library.renameList(listId, name);
    },

    async requestSummary(url, text) {
      return summaryAnswer(clientFor(await requireSession()), url, text);
    },

    async cachedSummary(url, textSha256) {
      return clientFor(await requireSession()).library.cachedSummary(url, textSha256);
    },

    async nextJoke() {
      return clientFor(await requireSession()).library.nextJoke();
    },

    async listJokeSources() {
      return clientFor(await requireSession()).library.listJokeSources();
    },
  };
}
