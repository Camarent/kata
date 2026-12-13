import { CoreHttpError } from "./coreClient";
import type { PanelMessage, PanelReply } from "./messages";
import type { ExamModeProposal, ExamModeProposalDecision, ExamModeResultIn } from "./coreClientExamMode";
import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import type { ConceptAlias } from "./coreClientTypes";
import type { ExamModeProposalRow } from "./ui/panel/examModeProposals";
import type { ExamModeResultProps } from "./ui/panel/examModeResult";
import { EXAM_MODE_TEXT } from "./ui/strings";

/** The user's local calendar day as YYYY-MM-DD (not the UTC day). */
export function localDateIso(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Exam mode result screen before any answer is entered: the date is today, the rest blank. */
function emptyExamModeResult(): ExamModeResultProps {
  return {
    topics: [],
    weakPoints: [],
    score: "",
    resultDate: localDateIso(new Date()),
    passed: null,
    notAnalysed: 0,
  };
}

/**
 * Puts an exam screen over the Settings tab. It clears Review, any open Settings sub-page and a sign-out
 * confirm, because those would otherwise hide the screen. The caller redraws.
 */
export function showExamScreen(state: PanelState, screen: NonNullable<PanelState["examScreen"]>): void {
  state.review = null;
  state.reviewQuiz = null;
  state.settingsPage = null;
  state.signOutConfirm = null;
  state.tab = "settings";
  state.examScreen = screen;
}

/** Only a confirmed or dismissed decision counts as decided; anything else leaves the row open. */
function decisionOf(decision: string | undefined): "confirmed" | "dismissed" | null {
  return decision === "confirmed" || decision === "dismissed" ? decision : null;
}

/** What the exam-mode wiring needs from the panel boot: the state, the panel message senders, the alias lookup and the redraw. */
export interface ExamModeDeps {
  state: PanelState;
  send: <T>(message: PanelMessage) => Promise<T>;
  sendMessage: (message: PanelMessage) => Promise<PanelReply>;
  listConceptAliases: (conceptId: number) => Promise<ConceptAlias[]>;
  draw: () => void;
}

/** A concept's alias texts; a failed lookup gives none, so the row still shows. */
async function aliasTexts(
  listConceptAliases: ExamModeDeps["listConceptAliases"],
  conceptId: number,
): Promise<string[]> {
  try {
    return (await listConceptAliases(conceptId)).map((alias) => alias.alias);
  } catch {
    return [];
  }
}

/**
 * A core proposal as a row of the proposals screen. Only an open row looks up its aliases: a decided row
 * keeps its decision and needs none.
 */
async function proposalRow(
  proposal: ExamModeProposal,
  listConceptAliases: ExamModeDeps["listConceptAliases"],
): Promise<ExamModeProposalRow> {
  const decision = decisionOf(proposal.decision?.decision);
  const row = { key: proposal.key, name: proposal.name ?? "", decision };
  if (decision !== null || proposal.concept_id === null) return row;
  return { ...row, aliases: await aliasTexts(listConceptAliases, proposal.concept_id) };
}

/** The exam-mode part of the panel: its handlers, the state re-read, and the end-in-flight flag. */
export interface ExamModeWiring {
  handlers: Pick<PanelHandlers, "onExamModeToggle" | "examModeResult" | "examModeProposals">;
  loadExamMode: (userEnded?: boolean) => Promise<void>;
  endInFlight: () => boolean;
}

/** Builds the exam-mode handlers and the state re-read over the panel boot context. */
export function examModeWiring(deps: ExamModeDeps): ExamModeWiring {
  const { state, send, sendMessage, listConceptAliases, draw } = deps;
  /** True while the user's end of exam mode is sent and re-read (see onExamModeToggle). */
  let examEndInFlight = false;
  /**
   * Reads whether exam mode is on from the background; a refused or failed read counts as off. Never rejects.
   * A flag that was on and now reads as expired (idle timeout) shows the idle message, unless the user ended it.
   */
  const loadExamMode = async (userEnded = false): Promise<void> => {
    const wasOn = state.examMode === true;
    let expired = false;
    try {
      const reply = await sendMessage({ type: "panel:examMode:state" });
      state.examMode = reply.ok && reply.data != null;
      expired = wasOn && reply.ok && reply.data == null;
    } catch {
      state.examMode = false;
    }
    if (expired && !userEnded) state.status = { kind: "notice", text: EXAM_MODE_TEXT.errorIdle };
  };

  /**
   * Proposals after a saved result; core answers 409 while the session is still open, and that
   * (or any refusal) shows nothing. One fetch per saved result: no retry loop.
   */
  const showExamModeProposals = async (): Promise<void> => {
    try {
      const proposals = await send<ExamModeProposal[]>({ type: "panel:examMode:proposals" });
      const rows = await Promise.all(proposals.map((proposal) => proposalRow(proposal, listConceptAliases)));
      state.examScreen = { kind: "em-proposals", rows };
    } catch {
      state.examScreen = null;
    }
    draw();
  };

  /** Sends one confirm or dismiss and marks the row decided; a refused decision leaves the row as it was. */
  const decideProposal = async (
    message: PanelMessage,
    key: string,
    decision: "confirmed" | "dismissed",
  ): Promise<void> => {
    try {
      await send<ExamModeProposalDecision>(message);
    } catch {
      return;
    }
    if (state.examScreen?.kind !== "em-proposals") return;
    const rows = state.examScreen.rows.map((row) => (row.key === key ? { ...row, decision } : row));
    state.examScreen = { kind: "em-proposals", rows };
    draw();
  };

  return {
    handlers: {
      async onExamModeToggle(next: boolean) {
        // A storage event while the user's end is in flight is that end: it must not show the idle message.
        examEndInFlight = !next;
        try {
          // A refused start or end leaves the switch where the core left it: the re-read below decides.
          try {
            await send<void>({ type: next ? "panel:examMode:start" : "panel:examMode:end" });
            // A start that reached the core clears an earlier "core unreachable" notice.
            if (state.status.kind === "notice" && state.status.text === EXAM_MODE_TEXT.errorCore) {
              state.status = { kind: "idle" };
            }
          } catch (err) {
            // No core answer on start: the core is unreachable and exam mode stays off (the re-read below).
            if (next && !(err instanceof CoreHttpError)) state.status = { kind: "notice", text: EXAM_MODE_TEXT.errorCore };
          }
          await loadExamMode(!next);
        } finally {
          examEndInFlight = false;
        }
        // Turning the switch off opens the result screen; the saved result then leads to the proposals.
        // A refused end leaves the switch on: no result screen then.
        // The result form draws in the Settings tab, so turning off from another tab selects that tab (as onOpenExamEntry does).
        if (!next && !state.examMode) showExamScreen(state, { kind: "em-result", result: emptyExamModeResult() });
        draw();
      },

      examModeResult: {
        async onSave(input: ExamModeResultIn) {
          // A refused save rejects: the result screen keeps the entered values.
          await send<void>({ type: "panel:examMode:saveResult", input });
          await showExamModeProposals();
        },
        onDone() {
          state.examScreen = null;
          draw();
        },
      },

      examModeProposals: {
        onConfirm(key: string) {
          void decideProposal({ type: "panel:examMode:confirm", key }, key, "confirmed");
        },
        onDismiss(key: string) {
          void decideProposal({ type: "panel:examMode:dismiss", key }, key, "dismissed");
        },
      },
    },
    loadExamMode,
    endInFlight: () => examEndInFlight,
  };
}
