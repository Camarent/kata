/**
 * Floating card, daily screen: today's five minutes. Loads the daily session items, shows them one at a
 * time through the shared quiz turn view, shows the point quote after each graded answer, then a done
 * state with the result counts. A pending answer is waited for; at the read limit the answer is kept
 * and Check again reads the grade. Text is kept in this file (see the screen text consts below).
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Btn } from "../jsx/Btn";
import { QuizTurn, type QuizGrade } from "../studyTurns";
import { studyMessage } from "../userMessage";
import { waitForGrade, type GradeWait } from "../gradeWait";
import type {
  StudyDailyAnswerIn,
  StudyDailyAnswerOut,
  StudyDailyOut,
} from "../../coreClientStudyFront";
import type { StudyGradeOut } from "../../coreClientStudy";

/*
 * Screen text. The screen inventory does not list the daily screen yet, so its copy lives here until the
 * inventory gains the screen id (then it moves to TEXT_CARD_DAILY in strings).
 */
const TITLE = "Today's five minutes";
const BACK = "Back";
const LOADING = "Loading today's five minutes...";
const REST = "Nothing is due today. Rest.";
const DONE = "Done for today. Well done.";
const RESULTS = "Results:";
const STILL_WAITING = "Still waiting:";
const SAVED = "Your answer is saved. It is not graded yet.";
const NOT_GRADED = "This answer could not be graded. Answer it again.";
const CHECK_AGAIN = "Check again";
const NEXT = "Next";

/** The verdicts the result line counts, in the order it shows them. */
const VERDICTS = ["correct", "partial", "wrong", "skipped"] as const;

/** The client calls the daily screen makes, named after the client functions; the caller binds the client. */
export interface DailyApi {
  getStudyDaily(): Promise<StudyDailyOut>;
  answerStudyDailyItem(
    pointId: number,
    input: StudyDailyAnswerIn,
  ): Promise<StudyDailyAnswerOut>;
  getStudyGrade(jobId: number): Promise<StudyGradeOut>;
}

interface CardDailyProps {
  readonly api: DailyApi;
  readonly onBack: () => void;
  /** Waits between two grade reads; the default is a real timer, a test passes an instant one. */
  readonly delay?: (ms: number) => Promise<void>;
}

/** What one item of the session ended with: its verdict, or still waiting for its grade. */
type Outcome =
  | { readonly kind: "graded"; readonly verdict: string }
  | { readonly kind: "waiting" };

/** Real wait between two grade reads. */
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** The daily session as a Preact component. */
export function CardDaily({ api, onBack, delay = pause }: CardDailyProps): JSX.Element {
  const [loaded, setLoaded] = useState<StudyDailyOut["items"] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.getStudyDaily().then(
      (out) => {
        if (live) setLoaded(out.items);
      },
      (err: unknown) => {
        if (live) setFailed(studyMessage(err));
      },
    );
    return () => {
      live = false;
    };
  }, [api]);

  let body: JSX.Element;
  if (failed !== null) {
    body = <p class="daily-error err">{failed}</p>;
  } else if (loaded === null) {
    body = <p class="daily-status">{LOADING}</p>;
  } else if (loaded.length === 0) {
    body = <p class="daily-rest">{REST}</p>;
  } else {
    body = <DailySession items={loaded} api={api} delay={delay} />;
  }

  return (
    <div class="card card-daily">
      <div class="card-head">
        <Btn label={BACK} onClick={onBack} cls="back" />
      </div>
      <h2>{TITLE}</h2>
      {body}
    </div>
  );
}

interface DailySessionProps {
  readonly items: StudyDailyOut["items"];
  readonly api: DailyApi;
  readonly delay: (ms: number) => Promise<void>;
}

/** The session of loaded items: one item at a time, its wait, its limit state, then the result line. */
function DailySession({ items, api, delay }: DailySessionProps): JSX.Element {
  const [index, setIndex] = useState(0);
  const [grade, setGrade] = useState<QuizGrade | null>(null);
  // The ask id of an answer still waiting at the read limit; null when no answer waits.
  const [waitingAsk, setWaitingAsk] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<readonly Outcome[]>([]);
  // Set when the card is removed: no grade read starts or goes on after that.
  const gone = useRef(false);
  useLayoutEffect(
    () => () => {
      gone.current = true;
    },
    [],
  );
  const isGone = (): boolean => gone.current;

  const item = items[index];
  if (item === undefined) {
    return (
      <div class="daily-finished">
        <p class="daily-done">{DONE}</p>
        <p class="daily-results">{resultLine(outcomes)}</p>
      </div>
    );
  }

  const advance = (outcome: Outcome): void => {
    setOutcomes((prev) => [...prev, outcome]);
    setIndex(index + 1);
    setGrade(null);
    setWaitingAsk(null);
    setNotice(null);
  };

  // Applies one grade reading of the ask: graded shows the verdict, failed says so, waiting keeps the limit state.
  const applyWait = (askId: number, wait: GradeWait<StudyGradeOut>): void => {
    if (wait.kind === "graded") {
      setGrade({ verdict: wait.reading.verdict ?? "", quote: wait.reading.quote });
      setWaitingAsk(null);
    } else if (wait.kind === "failed") {
      setWaitingAsk(null);
      setNotice(NOT_GRADED);
    } else {
      setWaitingAsk(askId);
    }
  };

  const submit = async (text: string): Promise<void> => {
    // A saved answer waits for its grade: sending again would drop its ask.
    if (waitingAsk !== null) return;
    setNotice(null);
    const out = await api.answerStudyDailyItem(item.point_id, { answer: text });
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
      const wait = await waitForGrade(() => api.getStudyGrade(askId), { delay, isGone });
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
        else applyWait(askId, reading.status === "graded" ? { kind: "graded", reading } : { kind: "failed", reading });
      })
      .catch((err: unknown) => setNotice(studyMessage(err)));
  };

  return (
    <div class="daily-session">
      <QuizTurn
        key={index}
        question={item.question_text}
        grade={grade}
        submit={submit}
        onNext={() => advance(grade === null ? { kind: "waiting" } : { kind: "graded", verdict: grade.verdict })}
      />
      {notice !== null && <p class="daily-error err">{notice}</p>}
      {waitingAsk !== null && (
        <div class="daily-limit">
          <p class="daily-status">{SAVED}</p>
          <Btn label={CHECK_AGAIN} onClick={() => checkAgain(waitingAsk)} cls="daily-check" />
          <Btn label={NEXT} onClick={() => advance({ kind: "waiting" })} cls="daily-next" />
        </div>
      )}
    </div>
  );
}

/** The result line after the last item: the count of each verdict, then the answers still waiting. */
function resultLine(outcomes: readonly Outcome[]): string {
  const counts = VERDICTS.map((verdict) => {
    const count = outcomes.filter((o) => o.kind === "graded" && o.verdict === verdict).length;
    return `${verdict} ${count}`;
  });
  const waiting = outcomes.filter((o) => o.kind === "waiting").length;
  return `${RESULTS} ${counts.join(", ")}. ${STILL_WAITING} ${waiting}.`;
}
