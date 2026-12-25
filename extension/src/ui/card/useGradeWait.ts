/**
 * The grade wait of a study card: an answer is graded now, or pending with an ask id that is read until it
 * is graded or failed. At the read limit the ask is kept, and Check again reads it again. The daily session
 * and the study quiz both use this hook.
 */
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { StudyGradeOut } from "../../coreClientStudy";
import { waitForGrade, type GradeWait } from "../gradeWait";
import type { QuizGrade } from "../studyTurns";
import { studyMessage } from "../userMessage";

/** Shown when an answer cannot be graded; the item stays open for a new answer. */
export const NOT_GRADED = "This answer could not be graded. Answer it again.";

/** The reply to one answer: graded now, or pending with the ask id that reads its grade. */
export interface AnswerReply {
  readonly status: "graded" | "pending";
  readonly ask_id: number | null;
  readonly verdict: string | null;
  readonly quote: string;
}

/** The one client call the wait makes: read the grade of an ask. */
export interface GradeReader {
  getStudyGrade(askId: number): Promise<StudyGradeOut>;
}

export interface UseGradeWaitOptions {
  readonly api: GradeReader;
  /** Waits between two grade reads; the caller passes the timer, a test passes an instant one. */
  readonly delay: (ms: number) => Promise<void>;
}

export interface GradeWaitState {
  /** The graded answer of the current item, or null before it is graded. */
  readonly grade: QuizGrade | null;
  /** The ask id of an answer still waiting at the read limit; null when no answer waits. */
  readonly waitingAsk: number | null;
  readonly notice: string | null;
  /** Sends one answer through `send` and waits for its grade. */
  readonly submit: (send: () => Promise<AnswerReply>) => Promise<void>;
  readonly checkAgain: (askId: number) => void;
  /** Clears the grade, the limit state and the notice; called when the card moves to the next item. */
  readonly reset: () => void;
}

export function useGradeWait({
  api,
  delay,
}: UseGradeWaitOptions): GradeWaitState {
  const [grade, setGrade] = useState<QuizGrade | null>(null);
  const [waitingAsk, setWaitingAsk] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Set when the card is removed: no grade read starts or goes on after that.
  const gone = useRef(false);
  useLayoutEffect(
    () => () => {
      gone.current = true;
    },
    [],
  );
  const isGone = (): boolean => gone.current;

  // Applies one grade reading of the ask: graded shows the verdict, failed says so, waiting keeps the limit state.
  const applyWait = (askId: number, wait: GradeWait<StudyGradeOut>): void => {
    if (wait.kind === "graded") {
      setGrade({
        verdict: wait.reading.verdict ?? "",
        quote: wait.reading.quote,
      });
      setWaitingAsk(null);
    } else if (wait.kind === "failed") {
      setWaitingAsk(null);
      setNotice(NOT_GRADED);
    } else {
      setWaitingAsk(askId);
    }
  };

  const submit = async (send: () => Promise<AnswerReply>): Promise<void> => {
    // A saved answer waits for its grade: sending again would drop its ask.
    if (waitingAsk !== null) return;
    setNotice(null);
    const out = await send();
    if (out.status === "graded") {
      setGrade({ verdict: out.verdict ?? "", quote: out.quote });
      return;
    }
    // A pending reply names its ask: the grade is read through it, never by sending the answer again.
    // Without an ask id the grade cannot be read: the item stays open and the notice asks for a new answer.
    if (out.ask_id === null) {
      setNotice(NOT_GRADED);
      return;
    }
    const askId = out.ask_id;
    try {
      const wait = await waitForGrade(() => api.getStudyGrade(askId), {
        delay,
        isGone,
      });
      applyWait(askId, wait);
    } catch (err: unknown) {
      // A read that fails mid-wait must not lose the ask: keep the limit state, so Check again
      // reads the grade and the answer is never sent twice.
      setWaitingAsk(askId);
      setNotice(studyMessage(err));
    }
  };

  const checkAgain = (askId: number): void => {
    setNotice(null);
    api
      .getStudyGrade(askId)
      .then((reading) => {
        if (reading.status === "pending") setWaitingAsk(askId);
        else
          applyWait(
            askId,
            reading.status === "graded"
              ? { kind: "graded", reading }
              : { kind: "failed", reading },
          );
      })
      .catch((err: unknown) => setNotice(studyMessage(err)));
  };

  const reset = (): void => {
    setGrade(null);
    setWaitingAsk(null);
    setNotice(null);
  };

  return { grade, waitingAsk, notice, submit, checkAgain, reset };
}
