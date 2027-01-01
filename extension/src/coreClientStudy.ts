/**
 * Core client calls for study: attempts, profile, known topics, ask poll, reports, quiz, explain back and
 * calibration. Each function takes the CoreClient and goes through its one request path (auth, timeout, error mapping).
 * Types come from the generated contract, not a hand-written copy.
 */

import type { CoreClient } from "./coreClient";
import type { Schemas } from "./generated/coreApi";

type StudyAttemptIn = Schemas["AttemptIn"];
type StudyAttemptCreated = Schemas["AttemptCreated"];
type StudyAttemptOut = Schemas["AttemptOut"];
type StudyKnownOut = Schemas["KnownOut"];
type StudyProfileIn = Schemas["ProfileIn"];
export type StudyProfileOut = Schemas["ProfileOut"];
export type StudyAskOut = Schemas["AskOut"];
export type StudyReportIn = Schemas["ReportIn"];
type StudyReportOut = Schemas["ReportOut"];
export type StudyQuizOut = Schemas["QuizOut"];
export type StudyGradeOut = Schemas["GradeOut"];
export type StudyQuizAnswerIn =
  Schemas["kata_core__api__routes__study_quiz__AnswerIn"];
export type StudyQuizAnswerOut =
  Schemas["kata_core__api__routes__study_quiz__AnswerOut"];
export type StudyExplainIn = Schemas["ExplainIn"];
export type StudyExplainQueuedOut = Schemas["ExplainQueuedOut"];
export type StudyExplainResultOut = Schemas["ExplainResultOut"];
export type StudyCalibrationStartIn =
  Schemas["kata_core__api__routes__study_calibration__StartIn"];
export type StudyCalibrationAnswerIn =
  Schemas["kata_core__api__routes__study_calibration__AnswerIn"];
export type StudyCalibrationOut = Schemas["CalibrationOut"];

/** Record one study attempt (`POST /v1/study/attempts`). */
export function postStudyAttempt(
  client: CoreClient,
  input: StudyAttemptIn,
): Promise<StudyAttemptCreated> {
  return client.request("POST /v1/study/attempts", { body: input });
}

/** The caller's recent attempts, newest first (`GET /v1/study/attempts`). */
export function listStudyAttempts(
  client: CoreClient,
  limit?: number,
): Promise<StudyAttemptOut[]> {
  return client.request("GET /v1/study/attempts", {
    query: limit === undefined ? {} : { limit },
  });
}

/** The caller's study profile (`GET /v1/study/profile`). */
export function getStudyProfile(client: CoreClient): Promise<StudyProfileOut> {
  return client.request("GET /v1/study/profile", {});
}

/** Replace the caller's study profile (`PUT /v1/study/profile`). */
export function putStudyProfile(
  client: CoreClient,
  input: StudyProfileIn,
): Promise<StudyProfileOut> {
  return client.request("PUT /v1/study/profile", { body: input });
}

/** The concepts the caller knows, with their state and confidence (`GET /v1/study/known`). */
export function listStudyKnown(client: CoreClient): Promise<StudyKnownOut[]> {
  return client.request("GET /v1/study/known", {});
}

/** Poll an ask job queued by the study worker (`GET /v1/study/asks/{job_id}`). */
export function pollStudyAsk(
  client: CoreClient,
  jobId: number,
): Promise<StudyAskOut> {
  return client.request("GET /v1/study/asks/{job_id}", {
    path: { job_id: jobId },
  });
}

/** Report a concept or point as wrong (`POST /v1/study/reports`). */
export function createStudyReport(
  client: CoreClient,
  input: StudyReportIn,
): Promise<StudyReportOut> {
  return client.request("POST /v1/study/reports", { body: input });
}

/** The caller's reports (`GET /v1/study/reports`). */
export function listStudyReports(
  client: CoreClient,
): Promise<StudyReportOut[]> {
  return client.request("GET /v1/study/reports", {});
}

/** Accept a report: the entity's trust is lowered (`POST /v1/study/reports/{report_id}/accept`). */
export function acceptStudyReport(
  client: CoreClient,
  reportId: number,
): Promise<StudyReportOut> {
  return client.request("POST /v1/study/reports/{report_id}/accept", {
    path: { report_id: reportId },
  });
}

/** Reject a report: the entity's trust is restored (`POST /v1/study/reports/{report_id}/reject`). */
export function rejectStudyReport(
  client: CoreClient,
  reportId: number,
): Promise<StudyReportOut> {
  return client.request("POST /v1/study/reports/{report_id}/reject", {
    path: { report_id: reportId },
  });
}

/** Create a quiz (`POST /v1/study/quizzes`). */
export function createStudyQuiz(client: CoreClient): Promise<StudyQuizOut> {
  return client.request("POST /v1/study/quizzes", {});
}

/** One quiz with its items (`GET /v1/study/quizzes/{quiz_id}`). */
export function getStudyQuiz(
  client: CoreClient,
  quizId: number,
): Promise<StudyQuizOut> {
  return client.request("GET /v1/study/quizzes/{quiz_id}", {
    path: { quiz_id: quizId },
  });
}

/** The grade of one grade ask of the caller (`GET /v1/study/asks/{job_id}/grade`): pending, graded or failed. */
export function getStudyGrade(
  client: CoreClient,
  jobId: number,
): Promise<StudyGradeOut> {
  return client.request("GET /v1/study/asks/{job_id}/grade", {
    path: { job_id: jobId },
  });
}

/** Answer one item of a quiz by its position (`POST /v1/study/quizzes/{quiz_id}/items/{pos}/answer`). */
export function answerStudyQuizItem(
  client: CoreClient,
  quizId: number,
  pos: number,
  input: StudyQuizAnswerIn,
): Promise<StudyQuizAnswerOut> {
  return client.request("POST /v1/study/quizzes/{quiz_id}/items/{pos}/answer", {
    path: { quiz_id: quizId, pos },
    body: input,
  });
}

/** Queue an explain-back check of the caller's explanation (`POST /study/explain-back`). */
export function postStudyExplainBack(
  client: CoreClient,
  input: StudyExplainIn,
): Promise<StudyExplainQueuedOut> {
  return client.request("POST /study/explain-back", { body: input });
}

/** Poll an explain-back job (`GET /study/explain-back/{job_id}`). */
export function getStudyExplainBack(
  client: CoreClient,
  jobId: number,
): Promise<StudyExplainResultOut> {
  return client.request("GET /study/explain-back/{job_id}", {
    path: { job_id: jobId },
  });
}

/** Start a calibration run on one concept (`POST /study/calibration`). */
export function startStudyCalibration(
  client: CoreClient,
  input: StudyCalibrationStartIn,
): Promise<StudyCalibrationOut> {
  return client.request("POST /study/calibration", { body: input });
}

/** Record the answer to the calibration probe of a run (`POST /study/calibration/{run_id}/answer`). */
export function answerStudyCalibration(
  client: CoreClient,
  runId: number,
  input: StudyCalibrationAnswerIn,
): Promise<StudyCalibrationOut> {
  return client.request("POST /study/calibration/{run_id}/answer", {
    path: { run_id: runId },
    body: input,
  });
}

/** Move a calibration run on to its next probe (`POST /study/calibration/{run_id}/next`). */
export function nextStudyCalibration(
  client: CoreClient,
  runId: number,
): Promise<StudyCalibrationOut> {
  return client.request("POST /study/calibration/{run_id}/next", {
    path: { run_id: runId },
  });
}
