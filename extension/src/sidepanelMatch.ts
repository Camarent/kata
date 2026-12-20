/**
 * Scan tab match handlers: the open match questions, their answers and the undo of a merge. Each call goes over
 * the open session's core; a refused call shows its message on the status line and keeps the rows.
 */

import type { CoreClient } from "./coreClient";
import type { MatchQuestion, MergeReason } from "./coreClientTypes";
import { answerMatchQuestion, listConceptMerges, listMatchQuestions, undoMerge, type MatchAnswer } from "./coreClientMatch";
import type { PanelState } from "./sidepanelState";

/** The concept ids of the questions, each once: the scan tab lists the merges of these concepts. */
export function questionConceptIds(questions: readonly MatchQuestion[]): number[] {
  return [...new Set(questions.map((question) => question.from_concept_id))];
}

/** The merges of each concept, one entry per merge id. A failed concept call is skipped; the other concepts still land. */
export async function mergeReasonsOf(client: CoreClient, conceptIds: readonly number[]): Promise<MergeReason[]> {
  const replies = await Promise.allSettled(conceptIds.map((conceptId) => listConceptMerges(client, conceptId)));
  const byId = new Map<number, MergeReason>();
  for (const reply of replies) {
    if (reply.status !== "fulfilled") continue;
    for (const merge of reply.value) byId.set(merge.id, merge);
  }
  return [...byId.values()];
}

/** The match handlers' dependencies: the panel state, its redraw and status line, the open-session client, and the error text. */
export interface MatchHandlerDeps {
  state: PanelState;
  draw: () => void;
  notice: (text: string) => void;
  /** A client for the open session, or null when signed out. */
  client: () => CoreClient | null;
  userMessage: (err: unknown) => string;
}

/** The match handlers the scan tab and the panel call; the closures share deps.state and redraw with deps.draw. */
export function buildMatchHandlers(deps: MatchHandlerDeps): {
  loadMatchQuestions: () => Promise<void>;
  onMatchAnswer: (questionId: number, answer: MatchAnswer) => Promise<void>;
  onUndoMerge: (mergeId: number) => Promise<void>;
} {
  const { state, draw, notice, userMessage } = deps;
  const allowlistClient = deps.client;

  /** Loads the open match questions and the merges of their concepts the scan tab shows, then redraws; a failed question load keeps the last lists. */
  const loadMatchQuestions = async (): Promise<void> => {
    const client = allowlistClient();
    if (client === null) return;
    try {
      const questions = await listMatchQuestions(client);
      state.matchQuestions = questions;
      state.mergeReasons = await mergeReasonsOf(client, questionConceptIds(questions));
    } catch {
      return;
    }
    draw();
  };

  /** Sends one match call over the open session's core, applies its local change, then reloads the open questions and their merges. A refused call shows its message on the status line and keeps the rows. A landed call that fails to reload keeps the local change and shows no error. */
  const matchCall = async (call: (client: CoreClient) => Promise<void>, onDone?: () => void): Promise<void> => {
    const client = allowlistClient();
    if (client === null) return;
    // The concepts of the questions before the call too: an accepted question leaves the list, its merge keeps its undo row.
    const conceptIds = questionConceptIds(state.matchQuestions ?? []);
    try {
      await call(client);
    } catch (err) {
      notice(userMessage(err));
      return;
    }
    onDone?.();
    try {
      const questions = await listMatchQuestions(client);
      state.matchQuestions = questions;
      state.mergeReasons = await mergeReasonsOf(client, [...new Set([...conceptIds, ...questionConceptIds(questions)])]);
    } catch {
      // The call landed: the local change stands until the next reload.
    }
    draw();
  };

  return {
    loadMatchQuestions,
    // The scan tab's match block: an answer or an undo over the open session's core; a refused call keeps the rows and shows its message.
    onMatchAnswer: (questionId: number, answer: MatchAnswer) =>
      matchCall(
        (client) => answerMatchQuestion(client, questionId, answer),
        // The answered question leaves the list at once, so a failed reload cannot leave it for a second answer.
        () => {
          state.matchQuestions = (state.matchQuestions ?? []).filter((question) => question.id !== questionId);
        },
      ),
    onUndoMerge: (mergeId: number) =>
      matchCall(
        (client) => undoMerge(client, mergeId),
        () => {
          state.mergeReasons = (state.mergeReasons ?? []).map((merge) => (merge.id === mergeId ? { ...merge, undone: true } : merge));
        },
      ),
  };
}
