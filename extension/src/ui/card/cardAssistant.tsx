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
/** The role the core gives the assistant's own turns (core assistant_reply ROLE_KATA); also its label here. */
const ROLE_KATA = "kata";
/** Ask kata polling: the wait between reads of the conversation, and how many reads before it gives up. */
const ASK_POLL_MS = 1000;
const ASK_POLL_LIMIT = 30;
/** Ask kata copy: the answer still pending at the poll limit, and the button that reads again. */
const ASK_PENDING = "Kata has not answered yet.";
const RETRY = "Retry";
/** Check answer copy: the grade ask failed, or its reply gave no verdict turn; the answer can be sent again. */
const CHECK_FAILED = "Kata could not grade the answer. Answer again.";
const CHECK_NO_VERDICT = "Kata gave no verdict on the answer. Answer again.";

/** Resolves after the given milliseconds: the wait between explain-back polls. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

/** An Ask kata answer that did not show: the conversation and the ask to read again. */
interface AskRetry {
  readonly conversationId: number;
  readonly askId: number;
  /** The check turn the answer is for, or null for an ask that is no check answer. */
  readonly checkTurnId: number | null;
}

/** A check turn whose answer is being graded (pending: its field is hidden) or was graded (answered). */
type CheckState = "pending" | "answered";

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
  // The check answers: the state of each check turn (absent: open, its field shows), and the typed answer kept per check.
  const [checkStates, setCheckStates] = useState<Record<number, CheckState>>({});
  const [checkDrafts, setCheckDrafts] = useState<Record<number, string>>({});

  /** A reply that carries a quiz turn replaces the quiz id; a reply without one keeps the current quiz. */
  function replaceQuizId(replied: StudyConversationOut["turns"]): void {
    const quiz = [...replied].reverse().find((turn) => turn.role === ROLE_KATA && turn.ref_kind === "quiz");
    if (quiz?.ref_id != null) setQuizId(quiz.ref_id);
  }

  /** Sets a check turn's state; null opens it again (its field shows with the typed answer kept). */
  function setCheckState(checkTurnId: number, state: CheckState | null): void {
    setCheckStates((current) => {
      const next = { ...current };
      if (state === null) delete next[checkTurnId];
      else next[checkTurnId] = state;
      return next;
    });
  }

  /** The check is graded: its state is answered and its typed answer is dropped. */
  function markChecked(checkTurnId: number): void {
    setCheckState(checkTurnId, "answered");
    setCheckDrafts((current) => {
      const next = { ...current };
      delete next[checkTurnId];
      return next;
    });
  }

  /**
   * Reads the conversation until the kata turn of the ask appears, then shows the turns. Reads are spaced by
   * ASK_POLL_MS and stop after ASK_POLL_LIMIT reads, or at a read error; both show a message with Retry.
   * A check answer (checkTurnId set) also reads its ask status at the limit: a failed ask or an answered one
   * without a verdict opens the answer field again, and only a pending ask shows Retry.
   */
  async function pollAnswer(
    conversationId: number,
    askId: number,
    checkTurnId: number | null,
  ): Promise<void> {
    const read = api.getStudyAssistant;
    if (read === undefined || removed.current) {
      if (checkTurnId !== null) setCheckState(checkTurnId, null);
      return;
    }
    // A free-text poll takes over the screen; a check poll keeps reading its own ask to the end, even when a newer ask
    // moves the screen on. Only the poll that owns the screen shows messages and Retry.
    const poll = checkTurnId === null ? ++askPoll.current : askPoll.current;
    const owns = (): boolean => poll === askPoll.current;
    const shownAtStart = shown.current;
    if (checkTurnId === null) setAskRetry(null);
    if (checkTurnId !== null) setCheckState(checkTurnId, "pending");
    const retry: AskRetry = { conversationId, askId, checkTurnId };
    for (let attempt = 0; attempt < ASK_POLL_LIMIT; attempt += 1) {
      if (attempt > 0) await delay(ASK_POLL_MS);
      if (removed.current || (checkTurnId === null && !owns())) return;
      let out: StudyConversationOut;
      try {
        out = await read(conversationId);
      } catch (err: unknown) {
        if (checkTurnId !== null) setCheckState(checkTurnId, null);
        if (owns()) {
          setError(studyMessage(err));
          setAskRetry(retry);
        }
        return;
      }
      if (removed.current || (checkTurnId === null && !owns())) return;
      if (out.turns.some((turn) => turn.role === ROLE_KATA && turn.ask_id === askId)) {
        // A newer reply shown since this poll began holds a newer conversation: this read does not replace it.
        if (shown.current === shownAtStart) {
          setTurns(out.turns);
          replaceQuizId(out.turns);
        } else if (checkTurnId !== null) {
          // The verdict of this check is still missing from the screen: its kata turn is added, nothing else is.
          const verdict = out.turns.filter((turn) => turn.role === ROLE_KATA && turn.ask_id === askId);
          setTurns((current) => {
            const shownIds = new Set(current.map((turn) => turn.id));
            const missing = verdict.filter((turn) => !shownIds.has(turn.id));
            return missing.length === 0 ? current : [...current, ...missing];
          });
        }
        if (checkTurnId !== null) markChecked(checkTurnId);
        return;
      }
    }
    if (checkTurnId === null) {
      setError(ASK_PENDING);
      setAskRetry(retry);
      return;
    }
    await settleCheck(owns, retry, checkTurnId);
  }

  /** At the poll limit of a check answer: reads the ask status and shows what it says. */
  async function settleCheck(owns: () => boolean, retry: AskRetry, checkTurnId: number): Promise<void> {
    let status = "pending";
    if (api.getStudyAsk !== undefined) {
      try {
        status = (await api.getStudyAsk(retry.askId)).status;
      } catch (err: unknown) {
        if (removed.current) return;
        setCheckState(checkTurnId, null);
        if (owns()) {
          setError(studyMessage(err));
          setAskRetry(retry);
        }
        return;
      }
    }
    if (removed.current) return;
    // The field returns whether or not this check still owns the screen; only the owner shows a message.
    setCheckState(checkTurnId, null);
    if (!owns()) return;
    if (status === "failed") {
      setError(CHECK_FAILED);
    } else if (status === "answered") {
      setError(CHECK_NO_VERDICT);
    } else {
      setError(ASK_PENDING);
      setAskRetry(retry);
    }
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
        if (isShown || checkTurnId !== null) void pollAnswer(id, askId, checkTurnId);
      } else if (checkTurnId !== null) {
        if (graded) markChecked(checkTurnId);
        else setCheckState(checkTurnId, null);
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

  /** Sends the typed answer of a check turn; the field hides while it is graded. A blank answer sends nothing. */
  function sendCheck(checkTurnId: number): void {
    const text = (checkDrafts[checkTurnId] ?? "").trim();
    if (text === "") return;
    setCheckState(checkTurnId, "pending");
    void post({ text, check_turn_id: checkTurnId }).then((sent) => {
      // A refused answer opens the field again, with the typed text kept.
      if (!sent) setCheckState(checkTurnId, null);
    });
  }

  /** Keeps the typed answer of a check turn in its field. */
  function setCheckDraft(checkTurnId: number, text: string): void {
    setCheckDrafts((current) => ({ ...current, [checkTurnId]: text }));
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
            void pollAnswer(askRetry.conversationId, askRetry.askId, askRetry.checkTurnId)
          }
          cls="retry"
        />
      )}
      <TurnList
        turns={turns}
        checks={{
          states: checkStates,
          drafts: checkDrafts,
          onDraft: setCheckDraft,
          onSend: sendCheck,
        }}
      />
    </div>
  );
}
