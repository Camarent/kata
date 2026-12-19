/**
 * Floating card, daily screen: today's five minutes. Loads the daily session items, shows them one at a
 * time through the shared quiz turn view, shows the point quote after each graded answer, then a done
 * state. A cold item looks like the others. Text is kept in this file (see the screen text consts below).
 */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Btn } from "../jsx/Btn";
import { QuizTurn, type QuizGrade } from "../studyTurns";
import { userMessage } from "../userMessage";
import type {
  StudyDailyAnswerIn,
  StudyDailyAnswerOut,
  StudyDailyOut,
} from "../../coreClientStudyFront";

/*
 * Screen text. The screen inventory does not list the daily screen yet, so its copy lives here until the
 * inventory gains the screen id (then it moves to TEXT_CARD_DAILY in strings).
 */
const TITLE = "Today's five minutes";
const BACK = "Back";
const LOADING = "Loading today's five minutes...";
const REST = "Nothing is due today. Rest.";
const DONE = "Done for today. Well done.";
const PENDING = "This answer is not graded yet. Try again.";

/** The two client calls the daily screen makes, named after the client functions; the caller binds the client. */
export interface DailyApi {
  getStudyDaily(): Promise<StudyDailyOut>;
  answerStudyDailyItem(
    pointId: number,
    input: StudyDailyAnswerIn,
  ): Promise<StudyDailyAnswerOut>;
}

export interface CardDailyProps {
  readonly api: DailyApi;
  readonly onBack: () => void;
}

/** The item the session shows: its question, its point and the grade of its answer once graded. */
interface Session {
  readonly items: StudyDailyOut["items"];
  readonly index: number;
  readonly grade: QuizGrade | null;
}

/** The daily session as a Preact component. */
export function CardDaily({ api, onBack }: CardDailyProps): JSX.Element {
  const [loaded, setLoaded] = useState<StudyDailyOut["items"] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [grade, setGrade] = useState<QuizGrade | null>(null);

  useEffect(() => {
    let live = true;
    api.getStudyDaily().then(
      (out) => {
        if (live) setLoaded(out.items);
      },
      (err: unknown) => {
        if (live) setFailed(userMessage(err));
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
    const session: Session = { items: loaded, index, grade };
    body = renderSession(session, api, (next) => {
      setIndex(next);
      setGrade(null);
    }, setGrade);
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

/** One item of the session through the shared quiz turn view, or the done state after the last item. */
function renderSession(
  session: Session,
  api: DailyApi,
  advance: (next: number) => void,
  setGrade: (grade: QuizGrade) => void,
): JSX.Element {
  const item = session.items[session.index];
  if (item === undefined) return <p class="daily-done">{DONE}</p>;
  return (
    <QuizTurn
      key={session.index}
      question={item.question_text}
      grade={session.grade}
      submit={async (text) => {
        const out = await api.answerStudyDailyItem(item.point_id, {
          answer: text,
        });
        // A pending reply has no grade: keep the item and show the retry line through the quiz turn error.
        if (out.status !== "graded") throw new Error(PENDING);
        setGrade({ verdict: out.verdict ?? "", quote: out.quote });
      }}
      onNext={() => advance(session.index + 1)}
    />
  );
}
