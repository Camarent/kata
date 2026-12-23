/**
 * Scan tab match handlers: the open match questions and the undo of a merge. Each call goes over
 * the open session's core; a refused call shows its message on the status line and keeps the rows.
 * The concepts whose merges still have an undo row are remembered in the local area, so the rows load again on open.
 */

import type { CoreClient } from "./coreClient";
import type { MatchQuestion, MergeReason } from "./coreClientTypes";
import { listConceptMerges, listMatchQuestions, undoMerge } from "./coreClientMatch";
import type { PanelState } from "./sidepanelState";
import type { StorageArea } from "./tokenStore";

/** Local storage key of the remembered concept ids and the server base URL they belong to. */
const MATCH_CONCEPTS_KEY = "matchRememberedConcepts";
/** At most this many remembered concepts are kept; the newest (last recorded) win. */
const MATCH_CONCEPT_CAP = 50;

/** The concept ids of the questions, each once: the scan tab lists the merges of these concepts. */
function questionConceptIds(questions: readonly MatchQuestion[]): number[] {
  return [...new Set(questions.map((question) => question.from_concept_id))];
}

/**
 * The merges of each concept, one entry per merge id, and the concepts worth remembering: those with an
 * undo row left and those whose call failed, in the order given. A failed concept call is skipped; the other concepts still land.
 */
async function mergeReasonsOf(client: CoreClient, conceptIds: readonly number[]): Promise<{ merges: MergeReason[]; remembered: number[] }> {
  const replies = await Promise.all(
    conceptIds.map((conceptId) =>
      listConceptMerges(client, conceptId).then(
        (merges) => ({ conceptId, merges }),
        () => ({ conceptId, merges: null }),
      ),
    ),
  );
  const byId = new Map<number, MergeReason>();
  const remembered: number[] = [];
  for (const { conceptId, merges } of replies) {
    if (merges === null) {
      remembered.push(conceptId);
      continue;
    }
    for (const merge of merges) byId.set(merge.id, merge);
    if (merges.some((merge) => !merge.undone)) remembered.push(conceptId);
  }
  return { merges: [...byId.values()], remembered };
}

/** The integer concept ids stored for this server; a record of another server or a malformed one gives none. */
function parseRemembered(value: unknown, server: string): number[] {
  if (typeof value !== "object" || value === null) return [];
  if (!("server" in value) || value.server !== server) return [];
  if (!("ids" in value) || !Array.isArray(value.ids)) return [];
  const ids: readonly unknown[] = value.ids;
  return ids.filter((id): id is number => Number.isInteger(id));
}

/** The concept ids remembered for the open server. No area, no server, or a read error gives none. */
async function rememberedConceptIds(area: StorageArea | undefined, server: string | null): Promise<number[]> {
  if (area === undefined || server === null) return [];
  try {
    const items = await area.get(MATCH_CONCEPTS_KEY);
    return parseRemembered(items[MATCH_CONCEPTS_KEY], server);
  } catch {
    return [];
  }
}

/** Remembers the newest concept ids for the open server. A failed write only loses the reload memory; the rows already show. */
async function rememberConceptIds(area: StorageArea | undefined, server: string | null, ids: readonly number[]): Promise<void> {
  if (area === undefined || server === null) return;
  try {
    await area.set({ [MATCH_CONCEPTS_KEY]: { server, ids: ids.slice(-MATCH_CONCEPT_CAP) } });
  } catch {
    // The memory is a convenience: the next load reads the merges of the open questions again.
  }
}

/** The match handlers' dependencies: the panel state, its redraw and status line, the open-session client, the error text, and the local area that remembers concepts. */
interface MatchHandlerDeps {
  state: PanelState;
  draw: () => void;
  notice: (text: string) => void;
  /** A client for the open session, or null when signed out. */
  client: () => CoreClient | null;
  userMessage: (err: unknown) => string;
  /** The local storage area for the remembered concepts; absent in tests that never store them, then nothing is remembered. */
  area?: StorageArea;
}

/** The match handlers the scan tab and the panel call; the closures share deps.state and redraw with deps.draw. */
export function buildMatchHandlers(deps: MatchHandlerDeps): {
  loadMatchQuestions: () => Promise<void>;
  onUndoMerge: (mergeId: number) => Promise<void>;
} {
  const { state, draw, notice, userMessage, area } = deps;
  const allowlistClient = deps.client;

  /** Reads the open questions, then the merges of the remembered, the extra and the open concepts, and remembers the concepts that still have an undo row. A failed question read throws and keeps the last lists. */
  const reloadRows = async (client: CoreClient, extraConceptIds: readonly number[]): Promise<void> => {
    const questions = await listMatchQuestions(client);
    state.matchQuestions = questions;
    const server = state.session?.baseUrl ?? null;
    const remembered = await rememberedConceptIds(area, server);
    // A concept seen again in this load moves to the end, so the cap keeps the re-seen ids over older unseen ones.
    const questionIds = questionConceptIds(questions);
    const seen = new Set([...extraConceptIds, ...questionIds]);
    const conceptIds = [...new Set([...remembered.filter((id) => !seen.has(id)), ...extraConceptIds, ...questionIds])];
    const merges = await mergeReasonsOf(client, conceptIds);
    state.mergeReasons = merges.merges;
    await rememberConceptIds(area, server, merges.remembered);
  };

  /** Loads the open match questions and the merges of their concepts the scan tab shows, then redraws; a failed question load keeps the last lists. */
  const loadMatchQuestions = async (): Promise<void> => {
    const client = allowlistClient();
    if (client === null) return;
    try {
      await reloadRows(client, []);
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
      await reloadRows(client, conceptIds);
    } catch {
      // The call landed: the local change stands until the next reload.
    }
    draw();
  };

  return {
    loadMatchQuestions,
    // The scan tab's match block: an undo over the open session's core; a refused call keeps the rows and shows its message.
    onUndoMerge: (mergeId: number) =>
      matchCall(
        (client) => undoMerge(client, mergeId),
        () => {
          state.mergeReasons = (state.mergeReasons ?? []).map((merge) => (merge.id === mergeId ? { ...merge, undone: true } : merge));
        },
      ),
  };
}
