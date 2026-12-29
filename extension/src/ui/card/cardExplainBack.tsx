/**
 * Floating card, explain-back view: a typed explanation is queued as an explain-back check of the page's
 * study concept, then polled until the core answers. The explanation is never posted as a chat turn.
 * Text is kept in this file (the turn view keeps its own copy in studyTurns).
 */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { ExplainBackTurn, type ExplainBackGrade } from "../studyTurns";
import type { StudyConceptInput } from "./cardCalibrate";
import type { StudyConceptId } from "../../studyConceptId";
import type {
  StudyExplainIn,
  StudyExplainQueuedOut,
  StudyExplainResultOut,
} from "../../coreClientStudy";
import type { GraphConceptOut } from "../../coreClientGraph";

/** Explain-back polling: the wait between reads of the job, and how many reads before the check is given up. */
const EXPLAIN_POLL_MS = 1000;
const EXPLAIN_POLL_LIMIT = 60;
/** Explain-back error copy: a check the core failed, and a check still pending at the poll limit. */
const EXPLAIN_FAILED = "explain-back job failed";
const EXPLAIN_PENDING = "explain-back job still pending after the poll limit";
/** Shown with the id of a covered or missed point the concept does not list (should not happen). */
const POINT_UNNAMED = "point";

/** The three client calls of an explain-back check; the caller binds the client. */
export interface ExplainBackApi {
  postStudyExplainBack(
    input: StudyConceptInput<StudyExplainIn>,
  ): Promise<StudyExplainQueuedOut>;
  getStudyExplainBack(jobId: number): Promise<StudyExplainResultOut>;
  /** Reads one concept with its points: the check's covered and missed ids are named by these points' questions. */
  getGraphConcept(conceptId: StudyConceptId): Promise<GraphConceptOut>;
}

/** The check target: the client and the matched study concept of the page. */
export interface ExplainBackTarget {
  readonly api: ExplainBackApi;
  readonly conceptId: StudyConceptId;
}

interface CardExplainBackProps {
  /** Null when the page has no matched concept: a typed explanation then runs no check. */
  readonly target: ExplainBackTarget | null;
}

/** Resolves after the given milliseconds: the wait between explain-back polls. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Queues the explain-back check of an explanation for the concept, then polls its job until the core
 * answers. Resolves with the covered and missed points; a failed or endless check throws.
 */
export async function explainBackCheck(
  target: ExplainBackTarget,
  text: string,
): Promise<ExplainBackGrade> {
  const { api, conceptId } = target;
  const queued = await api.postStudyExplainBack({
    concept_id: conceptId,
    explanation: text,
  });
  for (let read = 0; read < EXPLAIN_POLL_LIMIT; read += 1) {
    const out = await api.getStudyExplainBack(queued.job_id);
    if (out.status === "answered") {
      const concept = await api.getGraphConcept(conceptId);
      const questions = new Map(concept.points.map((point) => [point.id, point.question]));
      const named = (id: number): string => questions.get(id) ?? `${POINT_UNNAMED} ${id}`;
      return {
        covered: (out.covered ?? []).map(named),
        missed: (out.missed ?? []).map(named),
        followUp: out.follow_up?.question ?? null,
        quote: "",
      };
    }
    if (out.status === "failed") throw new Error(EXPLAIN_FAILED);
    await delay(EXPLAIN_POLL_MS);
  }
  throw new Error(EXPLAIN_PENDING);
}

/** The explain-back view: each typed explanation is checked; the grade shows its covered and missed points. */
export function CardExplainBack({ target }: CardExplainBackProps): JSX.Element {
  const [grade, setGrade] = useState<ExplainBackGrade | null>(null);
  const submit = async (text: string): Promise<void> => {
    // A new check clears the last grade first: a failed check then shows its error, not the old points.
    setGrade(null);
    if (target === null) return;
    setGrade(await explainBackCheck(target, text));
  };
  return <ExplainBackTurn grade={grade} submit={submit} />;
}
