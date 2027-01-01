/**
 * The Ask kata polling and the check answers of the assistant screen (cardAssistant): the poll reads a conversation
 * until its kata turn of an ask appears, and a check answer keeps its state and its typed answer per check turn.
 * The screen passes in its refs, setters and post; the hook owns only the check state.
 */
import { useState, type Dispatch, type StateUpdater } from "preact/hooks";
import type { StudyAskOut } from "../../coreClientStudy";
import type { StudyConversationOut } from "../../coreClientStudyFront";
import { studyMessage } from "../userMessage";

/** The role the core gives the assistant's own turns (core assistant_reply ROLE_KATA); also its label here. */
export const ROLE_KATA = "kata";
/** Ask kata polling: the wait between reads of the conversation, and how many reads before it gives up. */
const ASK_POLL_MS = 1000;
const ASK_POLL_LIMIT = 30;
/** Ask kata copy: the answer still pending at the poll limit. */
const ASK_PENDING = "Kata has not answered yet.";
/** Check answer copy: the grade ask failed, or its reply gave no verdict turn; the answer can be sent again. */
const CHECK_FAILED = "Kata could not grade the answer. Answer again.";
const CHECK_NO_VERDICT = "Kata gave no verdict on the answer. Answer again.";

/** Resolves after the given milliseconds: the wait between ask polls. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** An Ask kata answer that did not show: the conversation and the ask to read again. */
export interface AskRetry {
  readonly conversationId: number;
  readonly askId: number;
  /** The check turn the answer is for, or null for an ask that is no check answer. */
  readonly checkTurnId: number | null;
}

/** A check turn whose answer is being graded (pending: its field is hidden) or was graded (answered). */
export type CheckState = "pending" | "answered";

/** The two read calls of the poll; the screen's api satisfies it structurally. */
export interface AskPollApi {
  getStudyAssistant?(conversationId: number): Promise<StudyConversationOut>;
  getStudyAsk?(jobId: number): Promise<StudyAskOut>;
}

/** What the hook reads and sets on the screen: its api, its refs, its setters and its post. */
export interface AskPollScreen {
  readonly api: AskPollApi;
  /** The Ask kata poll in progress: a newer post or Back moves it on, so an older poll stops. */
  readonly askPoll: { current: number };
  /** Set when the screen is removed: no poll reads or starts after that. */
  readonly removed: { current: boolean };
  /** Sequence of the reply last shown. */
  readonly shown: { current: number };
  readonly setTurns: Dispatch<StateUpdater<StudyConversationOut["turns"]>>;
  readonly replaceQuizId: (replied: StudyConversationOut["turns"]) => void;
  readonly setError: (message: string | null) => void;
  readonly setAskRetry: Dispatch<StateUpdater<AskRetry | null>>;
  /** Sends a check answer as a turn; resolves true when it was sent. */
  readonly post: (input: { text: string; check_turn_id: number }) => Promise<boolean>;
}

/** The poll's screen: the screen plus the check state the hook sets. */
interface PollScreen extends AskPollScreen {
  readonly setCheckState: (checkTurnId: number, state: CheckState | null) => void;
  readonly markChecked: (checkTurnId: number) => void;
}

/**
 * Reads the conversation until the kata turn of the ask appears, then shows the turns. Reads are spaced by
 * ASK_POLL_MS and stop after ASK_POLL_LIMIT reads, or at a read error; both show a message with Retry.
 * A check answer (checkTurnId set) also reads its ask status at the limit: a failed ask or an answered one
 * without a verdict opens the answer field again, and only a pending ask shows Retry.
 */
async function pollAnswer(
  screen: PollScreen,
  conversationId: number,
  askId: number,
  checkTurnId: number | null,
): Promise<void> {
  const { api, askPoll, removed, shown, setTurns, replaceQuizId, setError, setAskRetry } = screen;
  const read = api.getStudyAssistant;
  if (read === undefined || removed.current) {
    if (checkTurnId !== null) screen.setCheckState(checkTurnId, null);
    return;
  }
  // A free-text poll takes over the screen; a check poll keeps reading its own ask to the end, even when a newer ask
  // moves the screen on. Only the poll that owns the screen shows messages and Retry.
  const poll = checkTurnId === null ? ++askPoll.current : askPoll.current;
  const owns = (): boolean => poll === askPoll.current;
  const shownAtStart = shown.current;
  if (checkTurnId === null) setAskRetry(null);
  if (checkTurnId !== null) screen.setCheckState(checkTurnId, "pending");
  const retry: AskRetry = { conversationId, askId, checkTurnId };
  for (let attempt = 0; attempt < ASK_POLL_LIMIT; attempt += 1) {
    if (attempt > 0) await delay(ASK_POLL_MS);
    if (removed.current || (checkTurnId === null && !owns())) return;
    let out: StudyConversationOut;
    try {
      out = await read(conversationId);
    } catch (err: unknown) {
      if (checkTurnId !== null) screen.setCheckState(checkTurnId, null);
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
          // Turn ids follow the order of the conversation: a verdict goes to its place, not to the end.
          return missing.length === 0 ? current : [...current, ...missing].sort((a, b) => a.id - b.id);
        });
      }
      if (checkTurnId !== null) screen.markChecked(checkTurnId);
      return;
    }
  }
  if (checkTurnId === null) {
    setError(ASK_PENDING);
    setAskRetry(retry);
    return;
  }
  await settleCheck(screen, owns, retry, checkTurnId);
}

/** At the poll limit of a check answer: reads the ask status and shows what it says. */
async function settleCheck(
  screen: PollScreen,
  owns: () => boolean,
  retry: AskRetry,
  checkTurnId: number,
): Promise<void> {
  const { api, removed, setError, setAskRetry } = screen;
  let status = "pending";
  if (api.getStudyAsk !== undefined) {
    try {
      status = (await api.getStudyAsk(retry.askId)).status;
    } catch (err: unknown) {
      if (removed.current) return;
      screen.setCheckState(checkTurnId, null);
      if (owns()) {
        setError(studyMessage(err));
        setAskRetry(retry);
      }
      return;
    }
  }
  if (removed.current) return;
  // The field returns whether or not this check still owns the screen; only the owner shows a message.
  screen.setCheckState(checkTurnId, null);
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

/** The check answers and the ask poll of the screen: the check state, the typed answers and the poll. */
export function useAskPoll(screen: AskPollScreen) {
  const [checkStates, setCheckStates] = useState<Record<number, CheckState>>({});
  const [checkDrafts, setCheckDrafts] = useState<Record<number, string>>({});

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

  /** Keeps the typed answer of a check turn in its field. */
  function setCheckDraft(checkTurnId: number, text: string): void {
    setCheckDrafts((current) => ({ ...current, [checkTurnId]: text }));
  }

  /** Sends the typed answer of a check turn; the field hides while it is graded. A blank answer sends nothing. */
  function sendCheck(checkTurnId: number): void {
    const text = (checkDrafts[checkTurnId] ?? "").trim();
    if (text === "") return;
    setCheckState(checkTurnId, "pending");
    void screen.post({ text, check_turn_id: checkTurnId }).then((sent) => {
      // A refused answer opens the field again, with the typed text kept.
      if (!sent) setCheckState(checkTurnId, null);
    });
  }

  const pollScreen: PollScreen = { ...screen, setCheckState, markChecked };
  return {
    checkStates,
    checkDrafts,
    setCheckState,
    markChecked,
    setCheckDraft,
    sendCheck,
    pollAnswer: (conversationId: number, askId: number, checkTurnId: number | null): Promise<void> =>
      pollAnswer(pollScreen, conversationId, askId, checkTurnId),
  };
}
