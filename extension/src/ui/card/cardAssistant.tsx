/**
 * Floating card, assistant screen: five mode buttons, a free-text box and the turn list of one assistant
 * conversation. Every call carries the page url and the current text selection, read through `context`
 * when the call is made. Explain it back mounts CardExplainBack and Quiz me mounts CardStudyQuiz; both
 * use the shared turn views of studyTurns.
 * Text is kept in this file (see the screen text consts below).
 */
import type { JSX } from "preact";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Btn } from "../jsx/Btn";
import {
  CardCalibrate,
  type CalibrationApi,
  type StudyConceptInput,
} from "./cardCalibrate";
import type { StudyConceptId } from "../../studyConceptId";
import { CardDaily, type DailyApi } from "./cardDaily";
import { CardExplainBack, type ExplainBackApi, type ExplainBackTarget } from "./cardExplainBack";
import { CardStudyQuiz, type StudyQuizApi } from "./cardStudyQuiz";
import { TUTOR_CHECK_REF_KIND, TutorCheck } from "./cardTutorCheck";
import { studyMessage } from "../userMessage";
import { ROLE_KATA, useAskPoll, type AskRetry, type CheckState } from "./useAskPoll";
import type {
  StudyAssistantStartIn,
  StudyAssistantTurnIn,
  StudyConversationOut,
} from "../../coreClientStudyFront";
import type {
  StudyExplainIn,
  StudyExplainQueuedOut,
  StudyExplainResultOut,
  StudyAskOut,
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
/** The button that reads an Ask kata answer that did not show again. */
const RETRY = "Retry";

/** The page facts a call carries: url and title for the conversation, the selection for each turn. */
export interface AssistantPageContext {
  readonly pageUrl: string;
  readonly pageTitle: string;
  readonly selection: string;
  /** The paragraph of the selection (selectionParagraph); sent with typed text only. Absent: no paragraph is sent. */
  readonly paragraph?: string;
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
  /** Reads the status of one ask job (`panel:studyAsk`): pending, answered or failed. */
  getStudyAsk?(jobId: number): Promise<StudyAskOut>;
  /** Reads one quiz by its id (`panel:studyQuiz`). */
  getStudyQuiz?(quizId: number): Promise<StudyQuizOut>;
  /**
   * Grades the answer to one item of a quiz the core created for a Quiz me turn (the quiz view calls it).
   * The quiz view mounts only when the quiz reads and this call are all given.
   */
  answerStudyQuizItem?(
    quizId: number,
    pos: number,
    input: StudyQuizAnswerIn,
  ): Promise<StudyQuizAnswerOut>;
  /**
   * Queues the explain-back check of an explanation, and reads its job, and reads the concept of its points.
   * The explain-back view mounts with a check only when all three are given; without them it checks nothing.
   */
  postStudyExplainBack?(
    input: StudyConceptInput<StudyExplainIn>,
  ): Promise<StudyExplainQueuedOut>;
  getStudyExplainBack?(jobId: number): Promise<StudyExplainResultOut>;
  getGraphConcept?(conceptId: StudyConceptId): Promise<GraphConceptOut>;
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
  /** Runs when Today's five minutes starts the daily session, so the reminder counts the person as acted. */
  readonly onDailyStart?: () => void;
  readonly onBack: () => void;
}

/** Mode buttons: the turn button each one posts, and the shared view it mounts (if any). */
type ModeView = "explain" | "quiz" | "calibrate" | "daily" | "report" | null;
/** The views and buttons that act on the page's study concept: off while the page has no matched one. */
const STUDY_BOUND_VIEWS: readonly ModeView[] = ["explain", "calibrate", "report"];
const MODE_BUTTONS: readonly {
  readonly label: string;
  readonly button: StudyAssistantTurnIn["button"];
  readonly view: ModeView;
}[] = [
  { label: EXPLAIN, button: "explain_back", view: "explain" },
  { label: QUIZ, button: "quiz", view: "quiz" },
  { label: CALIBRATE, button: "calibrate", view: "calibrate" },
  { label: DAILY, button: "daily", view: "daily" },
  { label: REPORT, button: "report", view: "report" },
];

/** The check answers of the turn list: each check's state (absent: open) and its typed answer, and the two actions. */
interface CheckAnswers {
  readonly states: Record<number, CheckState>;
  readonly drafts: Record<number, string>;
  readonly onDraft: (checkTurnId: number, text: string) => void;
  readonly onSend: (checkTurnId: number) => void;
}

/** The turn list of the conversation: one line per turn with text, labelled by its role. */
function TurnList({
  turns,
  checks,
}: {
  turns: StudyConversationOut["turns"];
  checks: CheckAnswers;
}): JSX.Element {
  return (
    <ol class="assistant-turns">
      {turns.filter((turn) => turn.text.trim() !== "").map((turn) => (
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
          {turn.role === ROLE_KATA && turn.ref_kind === TUTOR_CHECK_REF_KIND ? (
            <TutorCheck
              question={turn.text}
              open={checks.states[turn.id] === undefined}
              draft={checks.drafts[turn.id] ?? ""}
              onDraft={(text) => checks.onDraft(turn.id, text)}
              onSend={() => checks.onSend(turn.id)}
            />
          ) : (
            <p class="assistant-turn-text">{turn.text}</p>
          )}
        </li>
      ))}
    </ol>
  );
}

/** The explain-back calls of the screen, or null when one is absent: the check then runs nothing. */
function explainBackApi(api: AssistantApi): ExplainBackApi | null {
  if (
    api.postStudyExplainBack === undefined ||
    api.getStudyExplainBack === undefined ||
    api.getGraphConcept === undefined
  )
    return null;
  return {
    postStudyExplainBack: api.postStudyExplainBack.bind(api),
    getStudyExplainBack: api.getStudyExplainBack.bind(api),
    getGraphConcept: api.getGraphConcept.bind(api),
  };
}

/** The quiz calls of the screen, or null when one is absent: the quiz view then does not mount. */
function studyQuizApi(api: AssistantApi): StudyQuizApi | null {
  if (
    api.getStudyQuiz === undefined ||
    api.answerStudyQuizItem === undefined ||
    api.getStudyGrade === undefined
  )
    return null;
  return {
    getStudyQuiz: api.getStudyQuiz.bind(api),
    answerStudyQuizItem: api.answerStudyQuizItem.bind(api),
    getStudyGrade: api.getStudyGrade.bind(api),
  };
}

/** The assistant screen as a Preact component. */
export function CardAssistant({
  api,
  context,
  calibration,
  daily,
  onDailyStart,
  onBack,
}: CardAssistantProps): JSX.Element {
  const [turns, setTurns] = useState<StudyConversationOut["turns"]>([]);
  const [view, setView] = useState<ModeView>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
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
  // The quiz the Quiz me turn created: kept until a newer quiz turn replaces it, so free text sent mid-quiz keeps it mounted.
  const [quizId, setQuizId] = useState<number | null>(null);
  // The check answers and the Ask kata poll: the hook keeps the check states and drafts, and reads each ask.
  const checks = useAskPoll({
    api,
    askPoll,
    removed,
    shown,
    setTurns,
    replaceQuizId,
    setError,
    setAskRetry,
    post,
  });

  /** A reply that carries a quiz turn replaces the quiz id; a reply without one keeps the current quiz. */
  function replaceQuizId(replied: StudyConversationOut["turns"]): void {
    const quiz = [...replied].reverse().find((turn) => turn.role === ROLE_KATA && turn.ref_kind === "quiz");
    if (quiz?.ref_id != null) setQuizId(quiz.ref_id);
  }

  /**
   * Posts one turn; starts the conversation first when none exists yet. Resolves true when the turn was sent,
   * false when it failed (the shared error text is shown then).
   */
  async function post(
    input: Omit<StudyAssistantTurnIn, "page_url" | "selection" | "paragraph">,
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
      // The paragraph is read now, at send time, and only a typed turn carries it.
      const out = await api.postStudyAssistantTurn(id, {
        ...input,
        page_url: ctx.pageUrl,
        selection: ctx.selection,
        ...(input.text !== undefined && ctx.paragraph !== undefined ? { paragraph: ctx.paragraph } : {}),
      });
      const isShown = seq > shown.current;
      if (isShown) {
        shown.current = seq;
        setTurns(out.turns);
        replaceQuizId(out.turns);
      }
      // The user turn of an ask: its kata answer comes later, so the screen reads the conversation for it.
      const asked = [...out.turns].reverse().find((turn) => turn.role !== ROLE_KATA);
      const askId = asked?.ask_id ?? null;
      const checkTurnId = input.check_turn_id ?? null;
      const graded = askId !== null && out.turns.some((turn) => turn.role === ROLE_KATA && turn.ask_id === askId);
      // A reply shown later than this post does not poll a free-text ask; a check answer always polls its own ask.
      if (askId !== null && !graded) {
        if (isShown || checkTurnId !== null) void checks.pollAnswer(id, askId, checkTurnId);
      } else if (checkTurnId !== null) {
        if (graded) checks.markChecked(checkTurnId);
        else checks.setCheckState(checkTurnId, null);
      }
      return true;
    } catch (err: unknown) {
      setError(studyMessage(err));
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

  const wiring = calibration?.();
  const unmatched = wiring?.kind === "unmatched" ? wiring : null;
  // The explain-back check target: the matched concept with the read calls; null when the page has no match.
  const explainCalls = explainBackApi(api);
  const explainTarget: ExplainBackTarget | null =
    wiring?.kind === "matched" && explainCalls !== null
      ? { api: explainCalls, conceptId: wiring.conceptId }
      : null;
  const explainView = view === "explain" && <CardExplainBack target={explainTarget} />;
  const calibrationView = view === "calibrate" &&
    wiring?.kind === "matched" && (
      <CardCalibrate api={wiring.api} conceptId={wiring.conceptId} />
    );
  const dailyView = view === "daily" && daily !== undefined && (
    <CardDaily api={daily} onBack={() => setView(null)} />
  );
  // Memoized on api: a new object each render would make CardStudyQuiz read its quiz again on every keystroke.
  const quizApi = useMemo(() => studyQuizApi(api), [api]);
  const quizView = view === "quiz" && quizId !== null && quizApi !== null && (
    <CardStudyQuiz key={quizId} api={quizApi} quizId={quizId} />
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
                onDailyStart?.();
                setView("daily");
                return;
              }
              // Explain it back only opens its view: the explanation is checked when the person sends it.
              if (mode.view === "explain") {
                setView("explain");
                return;
              }
              if (mode.view === "quiz") setView("quiz");
              if (mode.view === "report") {
                // The report names the matched concept; with no match the button is off above.
                void post(
                  clickWiring?.kind === "matched"
                    ? { button: mode.button, concept_id: clickWiring.conceptId }
                    : { button: mode.button },
                );
                return;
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
          onClick={() =>
            void checks.pollAnswer(askRetry.conversationId, askRetry.askId, askRetry.checkTurnId)
          }
          cls="retry"
        />
      )}
      <TurnList
        turns={turns}
        checks={{
          states: checks.checkStates,
          drafts: checks.checkDrafts,
          onDraft: checks.setCheckDraft,
          onSend: checks.sendCheck,
        }}
      />
    </div>
  );
}
