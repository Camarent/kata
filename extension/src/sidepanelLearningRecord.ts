/**
 * Today tab learning-record handlers: the open lower questions (answer one, or keep it on a refused answer)
 * and a concept's evidence (open or close it). Each call goes over the open session's core. Exam mode on, a
 * failed exam-mode read or no open session sends no request and leaves no question in the state.
 */

import type { CoreClient } from "./coreClient";
import { CoreHttpError } from "./coreClientErrors";
import {
  answerLowerQuestion as postLowerAnswer,
  getConceptRecord,
  listLowerQuestions,
} from "./coreClientLearningRecord";
import { examLocked } from "./sidepanelExamMode";
import type { PanelState } from "./sidepanelState";

/** HTTP status the core answers when the question is no longer open: it is settled, so the list reloads. */
const QUESTION_SETTLED_STATUS = 409;

/** The learning-record handlers' dependencies: the panel state, its redraw, the open-session client, and the error text. */
interface LearningRecordHandlerDeps {
  state: PanelState;
  draw: () => void;
  /** A client for the open session, or null when signed out. */
  client: () => CoreClient | null;
  userMessage: (err: unknown) => string;
}

/** The learning-record handlers the Today tab calls; the closures share deps.state and redraw with deps.draw. */
export function buildLearningRecordHandlers(deps: LearningRecordHandlerDeps): {
  loadLowerQuestions: () => Promise<void>;
  onAnswerLowerQuestion: (questionId: number, lower: boolean) => Promise<void>;
  onToggleConceptEvidence: (conceptId: number) => Promise<void>;
  onReloadConceptEvidence: (conceptId: number) => Promise<void>;
} {
  const { state, draw, userMessage } = deps;
  /** The question ids with an answer call in flight: a second press on one of them sends nothing. */
  const answersInFlight = new Set<number>();
  /** Counts each evidence open and close: a reply whose number is no longer the current one changes nothing. */
  let evidenceSeq = 0;

  /** Reads the open lower questions into the state; a fresh list drops the last refused answer's message, which named a question that may be gone. A failed read keeps the last list and throws nothing. A reply after the session was dropped or replaced writes nothing. */
  const readLowerQuestions = async (client: CoreClient, session: PanelState["session"]): Promise<void> => {
    try {
      const questions = await listLowerQuestions(client);
      if (state.session !== session) return;
      state.lowerQuestions = questions;
      state.lowerQuestionError = undefined;
    } catch {
      // The list keeps its last value; the Today tab's daily suggestion does not depend on it.
    }
  };

  /** Loads the open lower questions when the session is open and exam mode is off; otherwise the state holds none. */
  const loadLowerQuestions = async (): Promise<void> => {
    const session = state.session;
    const client = deps.client();
    if (client === null || examLocked(state)) {
      state.lowerQuestions = [];
      draw();
      return;
    }
    await readLowerQuestions(client, session);
    draw();
  };

  /** Answers one open lower question, then removes it and reloads the list. A refused answer keeps the question and sets its message; a 409 reloads the list instead. A reply after the session was dropped or replaced writes nothing. */
  const onAnswerLowerQuestion = async (questionId: number, lower: boolean): Promise<void> => {
    const session = state.session;
    const client = deps.client();
    if (client === null || answersInFlight.has(questionId)) return;
    answersInFlight.add(questionId);
    try {
      await postLowerAnswer(client, questionId, lower);
      if (state.session !== session) return;
      state.lowerQuestions = (state.lowerQuestions ?? []).filter((question) => question.id !== questionId);
      state.lowerQuestionError = undefined;
      await readLowerQuestions(client, session);
    } catch (err) {
      if (state.session !== session) return;
      if (err instanceof CoreHttpError && err.status === QUESTION_SETTLED_STATUS) {
        await readLowerQuestions(client, session);
      } else {
        state.lowerQuestionError = userMessage(err);
      }
    } finally {
      answersInFlight.delete(questionId);
      draw();
    }
  };

  /** Loads a concept's evidence into the state, showing the loading line first. A reply for a concept closed or reloaded meanwhile, or after the session was dropped or replaced, changes nothing. */
  const loadConceptEvidence = async (conceptId: number): Promise<void> => {
    evidenceSeq += 1;
    const seq = evidenceSeq;
    const session = state.session;
    const client = deps.client();
    if (client === null) return;
    state.conceptEvidence = { conceptId, record: null, error: null };
    draw();
    const current = (): boolean =>
      seq === evidenceSeq && state.conceptEvidence?.conceptId === conceptId && state.session === session;
    try {
      const record = await getConceptRecord(client, conceptId);
      if (current()) state.conceptEvidence = { conceptId, record, error: null };
    } catch (err) {
      if (current()) state.conceptEvidence = { conceptId, record: null, error: userMessage(err) };
    }
    draw();
  };

  /** Opens a concept's evidence and loads it, or closes it when it is the open one. A reply for a concept closed meanwhile changes nothing. */
  const onToggleConceptEvidence = async (conceptId: number): Promise<void> => {
    if (state.conceptEvidence?.conceptId !== conceptId) {
      await loadConceptEvidence(conceptId);
      return;
    }
    evidenceSeq += 1;
    state.conceptEvidence = null;
    draw();
  };

  /** Loads the evidence again only while this concept is still the open one, so a late reload never reopens it. */
  const onReloadConceptEvidence = async (conceptId: number): Promise<void> => {
    if (state.conceptEvidence?.conceptId !== conceptId) return;
    await loadConceptEvidence(conceptId);
  };

  return {
    loadLowerQuestions,
    onAnswerLowerQuestion,
    onToggleConceptEvidence,
    onReloadConceptEvidence,
  };
}
