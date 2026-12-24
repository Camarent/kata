/**
 * Floating card, assistant screen: five mode buttons, a free-text box and the turn list of one assistant
 * conversation. Every call carries the page url and the current text selection, read through `context`
 * when the call is made. Explain it back and Quiz me mount the shared turn views of studyTurns.
 * Text is kept in this file (see the screen text consts below).
 */
import type { JSX } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { Btn } from "../jsx/Btn";
import { ExplainBackTurn, QuizTurn, type ExplainBackGrade, type QuizGrade } from "../studyTurns";
import {
  CardCalibrate,
  type CalibrationApi,
  type StudyConceptInput,
} from "./cardCalibrate";
import type { StudyConceptId } from "../../studyConcept";
import { CardDaily, type DailyApi } from "./cardDaily";
import { userMessage } from "../userMessage";
import type {
  StudyAssistantStartIn,
  StudyAssistantTurnIn,
  StudyConversationOut,
} from "../../coreClientStudyFront";
import type {
  StudyExplainIn,
  StudyExplainQueuedOut,
  StudyExplainResultOut,
  StudyGradeOut,
  StudyQuizAnswerIn,
  StudyQuizAnswerOut,
  StudyQuizOut,
} from "../../coreClientStudy";
import type { GraphConceptOut } from "../../coreClientGraph";

/*
 * Screen text. The screen inventory does not list the assistant screen yet, so its copy lives here
 * until the inventory gains the screen id (then it moves to TEXT_CARD_ASSISTANT in strings).
 */
const BACK = "Back";
const EXPLAIN = "Explain it back";
const QUIZ = "Quiz me";
const CALIBRATE = "Calibrate";
/** Why Explain it back and Calibrate are off: no study concept of the page, or several match it. */
const UNMATCHED_TEXT: Record<UnmatchedReason, string> = {
  none: "No study concept matches this page. Scan the page in the panel first.",
  ambiguous: "Several study concepts match this page, so none can be picked.",
};
const DAILY = "Today's five minutes";
const REPORT = "Report wrong";
const PLACEHOLDER = "Type a question";
const SEND = "Send";
const YOU = "You";
/** The role the core gives the assistant's own turns (core assistant_reply ROLE_KATA); also its label here. */
const ROLE_KATA = "kata";
/** Position of the quiz item this screen grades: the quiz turn references the quiz, whose first item is pos 0. */
const QUIZ_ITEM_POS = 0;
/** Explain-back polling: the wait between reads of the job, and how many reads before the check is given up. */
const EXPLAIN_POLL_MS = 1000;
const EXPLAIN_POLL_LIMIT = 60;
/** Explain-back error copy: a check the core failed, and a check still pending at the poll limit. */
const EXPLAIN_FAILED = "explain-back job failed";
const EXPLAIN_PENDING = "explain-back job still pending after the poll limit";
/** Ask kata polling: the wait between reads of the conversation, and how many reads before it gives up. */
const ASK_POLL_MS = 1000;
const ASK_POLL_LIMIT = 30;
/** Ask kata copy: the answer still pending at the poll limit, and the button that reads again. */
const ASK_PENDING = "Kata has not answered yet.";
const RETRY = "Retry";
/** Shown with the id of a covered or missed point the concept does not list (should not happen). */
const POINT_UNNAMED = "point";

/** Resolves after the given milliseconds: the wait between explain-back polls. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The page facts a call carries: url and title for the conversation, the selection for each turn. */
export interface AssistantPageContext {
  readonly pageUrl: string;
  readonly pageTitle: string;
  readonly selection: string;
}

/** The two client calls the screen makes, named after the client functions; the caller binds the client. */
export interface AssistantApi {
  startStudyAssistant(
    input: StudyAssistantStartIn,
  ): Promise<StudyConversationOut>;
  postStudyAssistantTurn(
    conversationId: number,
    input: StudyAssistantTurnIn,
  ): Promise<StudyConversationOut>;
  /**
   * Reads one conversation with its turns. After a turn whose user turn carries an ask id, the screen reads
   * until the kata turn of that ask appears. When absent, no answer shows after a turn.
   */
  getStudyAssistant?(conversationId: number): Promise<StudyConversationOut>;
  /** Reads the grade of one grade ask (`panel:studyGrade`); the card reads it the same way as the daily screen. */
  getStudyGrade?(jobId: number): Promise<StudyGradeOut>;
  /** Reads one quiz by its id (`panel:studyQuiz`). */
  getStudyQuiz?(quizId: number): Promise<StudyQuizOut>;
  /**
   * Grades the answer to one item of a quiz the core created for a Quiz me turn. When absent, the quiz
   * answer is posted but not graded, so no verdict or quote shows.
   */
  answerStudyQuizItem?(
    quizId: number,
    pos: number,
    input: StudyQuizAnswerIn,
  ): Promise<StudyQuizAnswerOut>;
  /**
   * Queues the explain-back check of an explanation, and reads its job. When any of these three is absent,
   * Explain it back posts the explanation as a plain assistant turn, so no covered or missed points show.
   */
  postStudyExplainBack?(
    input: StudyConceptInput<StudyExplainIn>,
  ): Promise<StudyExplainQueuedOut>;
  getStudyExplainBack?(jobId: number): Promise<StudyExplainResultOut>;
  /** Reads one concept with its points: the check's covered and missed ids are named by these points' questions. */
  getGraphConcept?(conceptId: StudyConceptId): Promise<GraphConceptOut>;
}

/** An Ask kata answer that did not show: the conversation and the ask to read again. */
interface AskRetry {
  readonly conversationId: number;
  readonly askId: number;
}

/** Why no study concept of the page is matched: none found (or no scan yet), or several match. */
export type UnmatchedReason = "none" | "ambiguous";

/**
 * The study wiring of Explain it back and Calibrate: the client and the matched study concept of the page, or the
 * reason the page has none (both buttons then stay off and show it).
 */
export type CalibrationWiring =
  | {
      readonly kind: "matched";
      readonly api: CalibrationApi;
      readonly conceptId: StudyConceptId;
    }
  | { readonly kind: "unmatched"; readonly reason: UnmatchedReason };

interface CardAssistantProps {
  readonly api: AssistantApi;
  /** Read at each call, so the selection is the one shown at click time. */
  readonly context: () => AssistantPageContext;
  /** Read at render and at click, so a scan finished after the screen was drawn is seen. When it gives wiring, the Calibrate button mounts the calibration view; otherwise Calibrate posts its turn only. */
  readonly calibration?: () => CalibrationWiring | undefined;
  /** The daily session client. When given, Today's five minutes mounts the session; otherwise it posts its turn only. */
  readonly daily?: DailyApi;
  readonly onBack: () => void;
}

/** Mode buttons: the turn button each one posts, and the shared view it mounts (if any). */
type ModeView = "explain" | "quiz" | "calibrate" | "daily" | null;
/** The views that act on the page's study concept: off while the page has no matched one. */
const STUDY_BOUND_VIEWS: readonly ModeView[] = ["explain", "calibrate"];
const MODE_BUTTONS: readonly {
  readonly label: string;
  readonly button: StudyAssistantTurnIn["button"];
  readonly view: ModeView;
}[] = [
  { label: EXPLAIN, button: "explain_back", view: "explain" },
  { label: QUIZ, button: "quiz", view: "quiz" },
  { label: CALIBRATE, button: "calibrate", view: "calibrate" },
  { label: DAILY, button: "daily", view: "daily" },
  { label: REPORT, button: "report", view: null },
];

/** The turn list of the conversation: one line per turn, labelled by its role. */
function TurnList({
  turns,
}: {
  turns: StudyConversationOut["turns"];
}): JSX.Element {
  return (
    <ol class="assistant-turns">
      {turns.map((turn) => (
        <li
          class={
            turn.role === ROLE_KATA
              ? "assistant-turn kata"
              : "assistant-turn user"
          }
          key={turn.id}
        >
          <span class="assistant-turn-role">
            {turn.role === ROLE_KATA ? ROLE_KATA : YOU}
          </span>
          <p class="assistant-turn-text">{turn.text}</p>
        </li>
      ))}
    </ol>
  );
}

/** The assistant screen as a Preact component. */
export function CardAssistant({
  api,
  context,
  calibration,
  daily,
  onBack,
}: CardAssistantProps): JSX.Element {
  const [turns, setTurns] = useState<StudyConversationOut["turns"]>([]);
  const [view, setView] = useState<ModeView>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  // The grade of the last quiz answer: null until the core grades it.
  const [quizGrade, setQuizGrade] = useState<QuizGrade | null>(null);
  // The grade of the last explanation: null until the core checks it.
  const [explainGrade, setExplainGrade] = useState<ExplainBackGrade | null>(null);
  // The conversation start in flight or done: concurrent posts await the same start, so one conversation is made.
  const started = useRef<Promise<number> | null>(null);
  // Posts in flight: the buttons stay disabled until the last one settles.
  const inFlight = useRef(0);
  // Sequence of the last post issued, and of the reply last shown: an older reply never replaces a newer one.
  const issued = useRef(0);
  const shown = useRef(0);
  // The Ask kata poll in progress: a newer post or Back moves it on, so an older poll stops.
  const askPoll = useRef(0);
  // Set when the screen is removed (the host drew another card): no poll reads or starts after that.
  const removed = useRef(false);
  useLayoutEffect(
    () => () => {
      removed.current = true;
    },
    [],
  );
  // The Ask kata answer that did not show: its Retry button reads it again.
  const [askRetry, setAskRetry] = useState<AskRetry | null>(null);

  /**
   * Reads the conversation until the kata turn of the ask appears, then shows the turns. Reads are spaced by
   * ASK_POLL_MS and stop after ASK_POLL_LIMIT reads, or at a read error; both show a message with Retry.
   */
  async function pollAnswer(conversationId: number, askId: number): Promise<void> {
    const read = api.getStudyAssistant;
    if (read === undefined || removed.current) return;
    const poll = ++askPoll.current;
    setAskRetry(null);
    const retry: AskRetry = { conversationId, askId };
    for (let attempt = 0; attempt < ASK_POLL_LIMIT; attempt += 1) {
      if (attempt > 0) await delay(ASK_POLL_MS);
      if (poll !== askPoll.current || removed.current) return;
      let out: StudyConversationOut;
      try {
        out = await read(conversationId);
      } catch (err: unknown) {
        if (poll === askPoll.current) {
          setError(userMessage(err));
          setAskRetry(retry);
        }
        return;
      }
      if (poll !== askPoll.current) return;
      if (out.turns.some((turn) => turn.role === ROLE_KATA && turn.ask_id === askId)) {
        setTurns(out.turns);
        return;
      }
    }
    setError(ASK_PENDING);
    setAskRetry(retry);
  }

  /**
   * Posts one turn; starts the conversation first when none exists yet. Resolves true when the turn was sent,
   * false when it failed (the shared error text is shown then).
   */
  async function post(
    input: Omit<StudyAssistantTurnIn, "page_url" | "selection">,
  ): Promise<boolean> {
    const ctx = context();
    const seq = ++issued.current;
    askPoll.current += 1;
    inFlight.current += 1;
    setPending(true);
    setError(null);
    setAskRetry(null);
    try {
      if (started.current === null) {
        const start = api
          .startStudyAssistant({
            mode: "assistant",
            page_url: ctx.pageUrl,
            page_title: ctx.pageTitle,
          })
          .then((out) => out.id);
        started.current = start;
        // A failed start is forgotten, so the next post starts afresh.
        start.catch(() => {
          if (started.current === start) started.current = null;
        });
      }
      const id = await started.current;
      const out = await api.postStudyAssistantTurn(id, {
        ...input,
        page_url: ctx.pageUrl,
        selection: ctx.selection,
      });
      if (seq > shown.current) {
        shown.current = seq;
        setTurns(out.turns);
        // The user turn of an ask: its kata answer comes later, so the screen reads the conversation for it.
        const asked = [...out.turns].reverse().find((turn) => turn.role !== ROLE_KATA);
        const askId = asked?.ask_id ?? null;
        if (askId !== null && !out.turns.some((turn) => turn.role === ROLE_KATA && turn.ask_id === askId)) {
          void pollAnswer(id, askId);
        }
      }
      return true;
    } catch (err: unknown) {
      setError(userMessage(err));
      return false;
    } finally {
      inFlight.current -= 1;
      setPending(inFlight.current > 0);
    }
  }

  /** Sends the typed text as a free-text turn; the box clears only when the turn was sent. Blank text sends nothing. */
  function sendDraft(): void {
    const text = draft.trim();
    if (text === "") return;
    void post({ text }).then((sent) => {
      // Text typed while the post was in flight stays in the box.
      if (sent) setDraft((current) => (current.trim() === text ? "" : current));
    });
  }

  /**
   * Checks one explanation for the calibrated concept: queues the explain-back job, then polls it until the
   * core answers. A failed or endless check throws; the turn view shows the shared failure copy.
   */
  async function explainBack(text: string): Promise<void> {
    // A new check clears the last grade first: a failed check then shows its error, not the old points.
    setExplainGrade(null);
    const wiring = calibration?.();
    // Unmatched: the button is off, so no check runs and the text is not posted as a chat turn.
    if (wiring?.kind === "unmatched") return;
    if (
      wiring === undefined ||
      api.postStudyExplainBack === undefined ||
      api.getStudyExplainBack === undefined ||
      api.getGraphConcept === undefined
    ) {
      await post({ text });
      return;
    }
    const queued = await api.postStudyExplainBack({
      concept_id: wiring.conceptId,
      explanation: text,
    });
    for (let read = 0; read < EXPLAIN_POLL_LIMIT; read += 1) {
      const out = await api.getStudyExplainBack(queued.job_id);
      if (out.status === "answered") {
        const concept = await api.getGraphConcept(wiring.conceptId);
        const questions = new Map(concept.points.map((point) => [point.id, point.question]));
        const named = (id: number): string => questions.get(id) ?? `${POINT_UNNAMED} ${id}`;
        setExplainGrade({
          covered: (out.covered ?? []).map(named),
          missed: (out.missed ?? []).map(named),
          followUp: out.follow_up?.question ?? null,
          quote: "",
        });
        return;
      }
      if (out.status === "failed") throw new Error(EXPLAIN_FAILED);
      await delay(EXPLAIN_POLL_MS);
    }
    throw new Error(EXPLAIN_PENDING);
  }

  const explainView = view === "explain" && (
    <ExplainBackTurn
      grade={explainGrade}
      submit={async (text) => {
        await explainBack(text);
      }}
    />
  );
  const wiring = calibration?.();
  const unmatched = wiring?.kind === "unmatched" ? wiring : null;
  const calibrationView = view === "calibrate" &&
    wiring?.kind === "matched" && (
      <CardCalibrate api={wiring.api} conceptId={wiring.conceptId} />
    );
  const dailyView = view === "daily" && daily !== undefined && (
    <CardDaily api={daily} onBack={() => setView(null)} />
  );
  const lastKata = [...turns].reverse().find((turn) => turn.role === ROLE_KATA);
  // The Quiz me turn's kata turn references the quiz the core created: its ref carries the quiz id.
  const quizId = lastKata?.ref_kind === "quiz" ? lastKata.ref_id : null;
  const quizView = view === "quiz" && lastKata !== undefined && (
    <QuizTurn
      question={lastKata.text}
      grade={quizGrade}
      submit={async (text) => {
        const sent = await post({ text });
        if (!sent || api.answerStudyQuizItem === undefined || quizId == null) return;
        try {
          const out = await api.answerStudyQuizItem(quizId, QUIZ_ITEM_POS, { answer: text });
          if (out.status === "graded" && out.verdict != null)
            setQuizGrade({ verdict: out.verdict, quote: out.quote });
        } catch (err: unknown) {
          setError(userMessage(err));
        }
      }}
      onNext={() => setView(null)}
    />
  );

  return (
    <div class="card card-assistant">
      <div class="card-head">
        <Btn
          label={BACK}
          onClick={() => {
            askPoll.current += 1;
            onBack();
          }}
          cls="back"
        />
      </div>
      <div class="btn-row">
        {MODE_BUTTONS.map((mode) => (
          <Btn
            key={mode.button}
            label={mode.label}
            disabled={
              pending ||
              (unmatched !== null && STUDY_BOUND_VIEWS.includes(mode.view))
            }
            onClick={() => {
              // Read at click time, so a scan finished after the screen was drawn is seen.
              const clickWiring = calibration?.();
              if (
                clickWiring?.kind === "unmatched" &&
                STUDY_BOUND_VIEWS.includes(mode.view)
              )
                return;
              if (mode.view === "calibrate" && clickWiring !== undefined) {
                setView("calibrate");
                return;
              }
              if (mode.view === "daily" && daily !== undefined) {
                setView("daily");
                return;
              }
              if (mode.view === "explain" || mode.view === "quiz") {
                if (mode.view === "quiz") setQuizGrade(null);
                if (mode.view === "explain") setExplainGrade(null);
                setView(mode.view);
              }
              void post({ button: mode.button });
            }}
            cls={`mode ${mode.button ?? ""}`}
          />
        ))}
      </div>
      {unmatched !== null && (
        <p class="assistant-reason">{UNMATCHED_TEXT[unmatched.reason]}</p>
      )}
      {explainView}
      {quizView}
      {calibrationView}
      {dailyView}
      <div class="assistant-free-text">
        <input
          type="text"
          value={draft}
          placeholder={PLACEHOLDER}
          onInput={(event) =>
            setDraft((event.target as HTMLInputElement).value)
          }
        />
        <Btn label={SEND} onClick={sendDraft} cls="send" disabled={pending} />
      </div>
      {error !== null && <p class="assistant-error err">{error}</p>}
      {askRetry !== null && (
        <Btn
          label={RETRY}
          onClick={() => void pollAnswer(askRetry.conversationId, askRetry.askId)}
          cls="retry"
        />
      )}
      <TurnList turns={turns} />
    </div>
  );
}
