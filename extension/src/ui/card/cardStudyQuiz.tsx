/**
 * Floating card, quiz view: loads one quiz by its id, shows its questions one at a time through the shared
 * quiz turn view, sends each answer to its own position, waits for a pending grade, then ends with a result
 * list of every question and its verdict. Text is kept in this file (see the screen text consts below).
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Btn } from "../jsx/Btn";
import { QuizTurn, type QuizGrade } from "../studyTurns";
import { studyMessage } from "../userMessage";
import { waitForGrade, type GradeWait } from "../gradeWait";
import type {
  StudyGradeOut,
  StudyQuizAnswerIn,
  StudyQuizAnswerOut,
  StudyQuizOut,
} from "../../coreClientStudy";

/*
 * Screen text. The screen inventory does not list the quiz screen yet, so its copy lives here until the
 * inventory gains the screen id.
 */
const LOADING = "Loading the quiz...";
const EMPTY = "There is nothing to quiz yet. Kata only asks about pages you have scanned.";
const RETRY = "Retry";
const NEXT = "Next";
const CHECK_AGAIN = "Check again";
const SAVED = "Your answer is saved. It is not graded yet.";
const NOT_GRADED = "This answer could not be graded. Answer it again.";
const NOT_GRADED_YET = "not graded";
const DONE = "Quiz done. Results:";

/** The client calls the quiz view makes, named after the client functions; the caller binds the client. */
export interface StudyQuizApi {
  getStudyQuiz(quizId: number): Promise<StudyQuizOut>;
  answerStudyQuizItem(
    quizId: number,
    pos: number,
    input: StudyQuizAnswerIn,
  ): Promise<StudyQuizAnswerOut>;
  getStudyGrade(askId: number): Promise<StudyGradeOut>;
}

interface CardStudyQuizProps {
  readonly api: StudyQuizApi;
  readonly quizId: number;
  /** Waits between two grade reads; the default is a real timer, a test passes an instant one. */
  readonly delay?: (ms: number) => Promise<void>;
}

/** One question of the result list: its verdict, or null while it is not graded. */
interface QuestionResult {
  readonly question: string;
  readonly verdict: string | null;
}

/** Real wait between two grade reads. */
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** The quiz as a Preact component: loads the quiz, then runs its session. */
export function CardStudyQuiz({ api, quizId, delay = pause }: CardStudyQuizProps): JSX.Element {
  const [loaded, setLoaded] = useState<StudyQuizOut | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Bumped by Retry, so the quiz is read again.
  const [reads, setReads] = useState(0);

  useEffect(() => {
    let live = true;
    setLoaded(null);
    setFailed(null);
    api.getStudyQuiz(quizId).then(
      (out) => {
        if (live) setLoaded(out);
      },
      (err: unknown) => {
        if (live) setFailed(studyMessage(err));
      },
    );
    return () => {
      live = false;
    };
  }, [api, quizId, reads]);

  let body: JSX.Element;
  if (failed !== null) {
    body = (
      <>
        <p class="quiz-error err">{failed}</p>
        <Btn label={RETRY} onClick={() => setReads((n) => n + 1)} cls="quiz-retry" />
      </>
    );
  } else if (loaded === null) {
    body = <p class="quiz-status">{LOADING}</p>;
  } else if (loaded.items.length === 0) {
    body = <p class="quiz-empty">{EMPTY}</p>;
  } else {
    body = <QuizSession items={loaded.items} quizId={quizId} api={api} delay={delay} />;
  }
  return <div class="quiz-view">{body}</div>;
}

interface QuizSessionProps {
  readonly items: StudyQuizOut["items"];
  readonly quizId: number;
  readonly api: StudyQuizApi;
  readonly delay: (ms: number) => Promise<void>;
}

/** The session of loaded items: one question at a time, its wait, then the result list. */
function QuizSession({ items, quizId, api, delay }: QuizSessionProps): JSX.Element {
  const [index, setIndex] = useState(0);
  const [grade, setGrade] = useState<QuizGrade | null>(null);
  // The ask id of an answer still waiting at the read limit; null when no answer waits.
  const [waitingAsk, setWaitingAsk] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [results, setResults] = useState<readonly QuestionResult[]>([]);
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
      <div class="quiz-finished">
        <p class="quiz-done">{DONE}</p>
        <ol class="quiz-results">
          {results.map((result, pos) => (
            <li key={pos}>{`${result.question}: ${result.verdict ?? NOT_GRADED_YET}`}</li>
          ))}
        </ol>
      </div>
    );
  }

  const advance = (verdict: string | null): void => {
    setResults((prev) => [...prev, { question: item.question_text, verdict }]);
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
    const out = await api.answerStudyQuizItem(quizId, item.pos, { answer: text });
    if (out.status === "graded" && out.verdict != null) {
      setGrade({ verdict: out.verdict, quote: out.quote });
      return;
    }
    // A pending reply names its ask: the grade is read through it, never by sending the answer again.
    if (out.ask_id === null) throw new Error(NOT_GRADED);
    const askId = out.ask_id;
    try {
      const wait = await waitForGrade(() => api.getStudyGrade(askId), { delay, isGone });
      applyWait(askId, wait);
    } catch (err: unknown) {
      // A read that fails mid-wait keeps the ask, so Check again reads the grade and the answer is never sent twice.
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
    <div class="quiz-session">
      <p class="quiz-progress">{`Question ${index + 1} of ${items.length}`}</p>
      <QuizTurn
        key={index}
        question={item.question_text}
        grade={grade}
        submit={submit}
        onNext={() => advance(grade?.verdict ?? null)}
      />
      {notice !== null && <p class="quiz-error err">{notice}</p>}
      {waitingAsk !== null && (
        <div class="quiz-limit">
          <p class="quiz-status">{SAVED}</p>
          <Btn label={CHECK_AGAIN} onClick={() => checkAgain(waitingAsk)} cls="quiz-check" />
          <Btn label={NEXT} onClick={() => advance(null)} cls="quiz-next" />
        </div>
      )}
    </div>
  );
}
