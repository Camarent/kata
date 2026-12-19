/**
 * Floating card, assistant screen: five mode buttons, a free-text box and the turn list of one assistant
 * conversation. Every call carries the page url and the current text selection, read through `context`
 * when the call is made. Explain it back and Quiz me mount the shared turn views of studyTurns.
 * Text is kept in this file (see the screen text consts below).
 */
import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { Btn } from "../jsx/Btn";
import { ExplainBackTurn, QuizTurn } from "../studyTurns";
import { CardCalibrate, type CalibrationApi } from "./cardCalibrate";
import { CardDaily, type DailyApi } from "./cardDaily";
import { userMessage } from "../userMessage";
import type {
  StudyAssistantStartIn,
  StudyAssistantTurnIn,
  StudyConversationOut,
} from "../../coreClientStudyFront";

/*
 * Screen text. The screen inventory does not list the assistant screen yet, so its copy lives here
 * until the inventory gains the screen id (then it moves to TEXT_CARD_ASSISTANT in strings).
 */
const BACK = "Back";
const EXPLAIN = "Explain it back";
const QUIZ = "Quiz me";
const CALIBRATE = "Calibrate";
const DAILY = "Today's five minutes";
const REPORT = "Report wrong";
const PLACEHOLDER = "Type a question";
const SEND = "Send";
const YOU = "You";
/** The role the core gives the assistant's own turns (core assistant_reply ROLE_KATA); also its label here. */
const ROLE_KATA = "kata";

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
}

/** The calibration run of the card: the client and the concept of the page it calibrates. */
export interface CalibrationWiring {
  readonly api: CalibrationApi;
  readonly conceptId: number;
}

export interface CardAssistantProps {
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
  // The conversation start in flight or done: concurrent posts await the same start, so one conversation is made.
  const started = useRef<Promise<number> | null>(null);
  // Posts in flight: the buttons stay disabled until the last one settles.
  const inFlight = useRef(0);
  // Sequence of the last post issued, and of the reply last shown: an older reply never replaces a newer one.
  const issued = useRef(0);
  const shown = useRef(0);

  /**
   * Posts one turn; starts the conversation first when none exists yet. Resolves true when the turn was sent,
   * false when it failed (the shared error text is shown then).
   */
  async function post(
    input: Omit<StudyAssistantTurnIn, "page_url" | "selection">,
  ): Promise<boolean> {
    const ctx = context();
    const seq = ++issued.current;
    inFlight.current += 1;
    setPending(true);
    setError(null);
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

  const explainView = view === "explain" && (
    <ExplainBackTurn
      grade={null}
      submit={async (text) => {
        await post({ text });
      }}
    />
  );
  const wiring = calibration?.();
  const calibrationView = view === "calibrate" && wiring !== undefined && (
    <CardCalibrate api={wiring.api} conceptId={wiring.conceptId} />
  );
  const dailyView = view === "daily" && daily !== undefined && (
    <CardDaily api={daily} onBack={() => setView(null)} />
  );
  const lastKata = [...turns].reverse().find((turn) => turn.role === ROLE_KATA);
  const quizView = view === "quiz" && lastKata !== undefined && (
    <QuizTurn
      question={lastKata.text}
      grade={null}
      submit={async (text) => {
        await post({ text });
      }}
      onNext={() => setView(null)}
    />
  );

  return (
    <div class="card card-assistant">
      <div class="card-head">
        <Btn label={BACK} onClick={onBack} cls="back" />
      </div>
      <div class="btn-row">
        {MODE_BUTTONS.map((mode) => (
          <Btn
            key={mode.button}
            label={mode.label}
            disabled={pending}
            onClick={() => {
              if (mode.view === "calibrate" && calibration?.() !== undefined) {
                setView("calibrate");
                return;
              }
              if (mode.view === "daily" && daily !== undefined) {
                setView("daily");
                return;
              }
              if (mode.view === "explain" || mode.view === "quiz")
                setView(mode.view);
              void post({ button: mode.button });
            }}
            cls={`mode ${mode.button ?? ""}`}
          />
        ))}
      </div>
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
      <TurnList turns={turns} />
    </div>
  );
}
