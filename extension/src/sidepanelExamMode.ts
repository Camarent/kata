import { CoreHttpError } from "./coreClient";
import type { PanelMessage, PanelReply } from "./messages";
import type {
  ExamImportPreview,
  ExamImportPreviewBody,
  ExamModeProposal,
  ExamModeProposalDecision,
  ExamModeProposalsWhy,
  ExamModeResultIn,
} from "./coreClientExamMode";
import type { ExamImportConfirmProps } from "./ui/panel/examImportConfirm";
import type { PanelHandlers } from "./types";
import type { PanelState } from "./sidepanelState";
import type { ConceptAlias } from "./coreClientTypes";
import type { ExamModeProposalRow, ProposalEmptyReason } from "./ui/panel/examModeProposals";
import type { ExamModeResultProps } from "./ui/panel/examModeResult";
import { EXAM_MODE_TEXT } from "./ui/strings";

/** True while exam mode is on or its state read failed: study views (Quiz me runs, the Scan quiz button) stay closed. */
export function examLocked(state: PanelState): boolean {
  return state.examMode === true || state.examReadFailed === true;
}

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

/** Only a known target counts as known; anything else is shown as Needs practice. */
function targetOf(target: string): "known" | "learning" {
  return target === "known" ? "known" : "learning";
}

/** Largest exam file the panel sends, in bytes (1 MB). The core also caps the text; this stops the send first. */
export const IMPORT_FILE_MAX_BYTES = 1024 * 1024;
/** Pause between preview polls, and how many polls before the import is reported as failed. */
const IMPORT_POLL_MS = 1000;
const IMPORT_POLL_TRIES = 60;
/** HTTP statuses of the preview poll: 202 pending, 200 ready. */
const HTTP_OK = 200;
const HTTP_ACCEPTED = 202;
/** HTTP status the core answers while exam mode is still on (import refused until it ends). */
const HTTP_CONFLICT = 409;

/** A file is text when its MIME type is text/* or its name ends in .txt or .md. */
function isTextFile(file: File): boolean {
  return file.type.startsWith("text/") || /\.(txt|md)$/i.test(file.name);
}

/** Resolves after `ms`; the import poll is the only caller. */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** The preview view of the import screen (its `kind` is "ready"). */
type ReadyImport = Extract<ExamImportConfirmProps, { kind: "ready" }>;

/** One preview poll reply as the background sends it: the HTTP status and the preview body when ready. */
interface ImportPreviewReply {
  status: number;
  body?: ExamImportPreviewBody;
}

/** A parsed preview as the screen shows it: every question kept, one row per new name and matched concept. */
function readyView(preview: ExamImportPreview): ReadyImport {
  const names = new Set<string>();
  const matched = new Set<number>();
  for (const question of preview.questions) {
    question.proposed_names.forEach((name) => names.add(name));
    question.concept_ids.forEach((id) => matched.add(id));
  }
  return {
    kind: "ready",
    title: preview.title,
    questions: preview.questions.map((question) => ({
      position: question.position,
      question: question.question,
      choices: question.choices,
      answer: question.answer,
      picked: question.picked,
      correct: question.correct,
      kept: true,
    })),
    concepts: [
      ...[...names].map((name) => ({ key: `new:${name}`, label: name, kind: "new" as const })),
      ...[...matched].map((id) => ({ key: `id:${id}`, label: `#${id}`, kind: "updated" as const })),
    ],
  };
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
  const row = { key: proposal.key, name: proposal.name ?? "", target: targetOf(proposal.target), decision };
  if (decision !== null || proposal.concept_id === null) return row;
  return { ...row, aliases: await aliasTexts(listConceptAliases, proposal.concept_id) };
}

/** The exam-mode part of the panel: its handlers, the state re-read, and the end-in-flight flag. */
export interface ExamModeWiring {
  handlers: Pick<PanelHandlers, "onExamModeToggle" | "examModeResult" | "examModeProposals" | "examModeImport">;
  /** Opens the import screen with its file chooser. */
  openImport: () => void;
  loadExamMode: (userEnded?: boolean) => Promise<void>;
  endInFlight: () => boolean;
}

/** Builds the exam-mode handlers and the state re-read over the panel boot context. */
export function examModeWiring(deps: ExamModeDeps): ExamModeWiring {
  const { state, send, sendMessage, listConceptAliases, draw } = deps;
  /** True while the user's end of exam mode is sent and re-read (see onExamModeToggle). */
  let examEndInFlight = false;
  /**
   * Reads whether exam mode is on from the background. A refused or failed read keeps the last known value and
   * sets examReadFailed, so the stored graph stays hidden until a read succeeds. Never rejects.
   * A flag that was on and now reads as expired (idle timeout) shows the idle message, unless the user ended it.
   */
  const loadExamMode = async (userEnded = false): Promise<void> => {
    const wasOn = state.examMode === true;
    let expired = false;
    let readFailed = false;
    try {
      const reply = await sendMessage({ type: "panel:examMode:state" });
      if (reply.ok) {
        state.examMode = reply.data != null;
        expired = wasOn && reply.data == null;
      } else {
        readFailed = true;
      }
    } catch {
      readFailed = true;
    }
    state.examReadFailed = readFailed;
    // Exam mode on, or the read failed: the page's stored answers go, so a later panel open draws none until a read succeeds.
    if (examLocked(state)) {
      state.graph = null;
      state.graphTopics = null;
      // An open quiz run (Review, track or page) goes too: it is study content the exam must not show.
      state.reviewQuiz = null;
      if (state.trackScreen?.kind === "quiz") {
        state.trackScreen = { kind: "detail", trackId: state.trackScreen.trackId };
      }
      // A daily session in the Today tab ends whichever path locked the exam.
      state.todaySession = false;
    }
    if (expired && !userEnded) state.status = { kind: "notice", text: EXAM_MODE_TEXT.errorIdle };
  };

  /** Why the session has no proposals; a failed call gives null, so the screen draws the generic sentence. */
  const proposalsReason = async (): Promise<ProposalEmptyReason | null> => {
    try {
      const why = await send<ExamModeProposalsWhy>({ type: "panel:examMode:proposalsWhy" });
      return why.reason;
    } catch {
      return null;
    }
  };

  /**
   * Proposals after a saved result; core answers 409 while the session is still open, and that
   * (or any refusal) shows nothing. One fetch per saved result: no retry loop.
   * The reason is asked only when the list is empty.
   * A list or failure that arrives after an import was opened, cancelled or failed is dropped.
   */
  const showExamModeProposals = async (): Promise<void> => {
    const gen = importGen;
    try {
      const proposals = await send<ExamModeProposal[]>({ type: "panel:examMode:proposals" });
      const rows = await Promise.all(proposals.map((proposal) => proposalRow(proposal, listConceptAliases)));
      const reason = rows.length === 0 ? await proposalsReason() : undefined;
      if (gen !== importGen) return;
      state.examScreen = { kind: "em-proposals", rows, reason };
    } catch {
      if (gen !== importGen) return;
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
    state.examScreen = { kind: "em-proposals", rows, reason: state.examScreen.reason };
    draw();
  };

  /** Import state: the ticket of the file being previewed, or null when no import is open. */
  let importTicket: number | null = null;
  /** Bumped by open, cancel and failure: a start, confirm or proposals load that resolves after one of them is stale and dropped. */
  let importGen = 0;
  /** Shows the import screen with its file chooser. */
  const openImport = (): void => {
    importGen += 1;
    importTicket = null;
    showExamScreen(state, { kind: "em-import", view: { kind: "choose" } });
    draw();
  };
  /** Puts the import screen into an error view; the ticket is dropped so nothing can be confirmed. */
  const importFailed = (message: string): void => {
    importGen += 1;
    importTicket = null;
    state.examScreen = { kind: "em-import", view: { kind: "error", message } };
    draw();
  };
  /** Polls the preview at a fixed pace, bounded; the page never waits on it. */
  const pollImport = async (ticket: number): Promise<void> => {
    for (let attempt = 0; attempt < IMPORT_POLL_TRIES; attempt += 1) {
      await delay(IMPORT_POLL_MS);
      if (importTicket !== ticket) return;
      let reply: ImportPreviewReply;
      try {
        reply = await send<ImportPreviewReply>({ type: "panel:examMode:importPreview", ticket });
      } catch {
        importFailed(EXAM_MODE_TEXT.importFailed);
        return;
      }
      if (reply.status === HTTP_ACCEPTED) continue;
      if (reply.status === HTTP_OK && reply.body?.preview !== undefined) {
        if (importTicket !== ticket) return;
        state.examScreen = { kind: "em-import", view: readyView(reply.body.preview) };
        draw();
        return;
      }
      importFailed(EXAM_MODE_TEXT.importFailed);
      return;
    }
    importFailed(EXAM_MODE_TEXT.importFailed);
  };
  /** Checks the chosen file, sends its text and polls for the preview. A bad type or size sends nothing. */
  const importFile = async (file: File): Promise<void> => {
    if (!isTextFile(file)) {
      importFailed(EXAM_MODE_TEXT.importTypeError);
      return;
    }
    if (file.size > IMPORT_FILE_MAX_BYTES) {
      importFailed(EXAM_MODE_TEXT.importSizeError);
      return;
    }
    state.examScreen = { kind: "em-import", view: { kind: "pending" } };
    draw();
    const gen = importGen;
    let ticket: number;
    try {
      const started = await send<{ ticket: number }>({ type: "panel:examMode:importStart", text: await file.text() });
      ticket = started.ticket;
    } catch {
      if (gen !== importGen) return;
      importFailed(EXAM_MODE_TEXT.importFailed);
      return;
    }
    // The user reopened or cancelled the import while the start was pending: drop this ticket.
    if (gen !== importGen) return;
    importTicket = ticket;
    await pollImport(ticket);
  };
  /** Confirm is the only call that saves: it sends the kept positions of the previewed ticket. */
  const confirmImport = async (): Promise<void> => {
    const ticket = importTicket;
    if (ticket === null || state.examScreen?.kind !== "em-import" || state.examScreen.view.kind !== "ready") return;
    const positions = state.examScreen.view.questions.filter((row) => row.kept).map((row) => row.position);
    const gen = importGen;
    try {
      await send<{ session_id: number }>({ type: "panel:examMode:importConfirm", ticket, positions });
    } catch (err) {
      // A failed confirm keeps the ticket and the ready view: the user can retry or cancel without re-uploading.
      if (importTicket !== ticket || state.examScreen?.kind !== "em-import" || state.examScreen.view.kind !== "ready") return;
      // A 409 means exam mode is still on: the user must end it before the import can be confirmed.
      const error = err instanceof CoreHttpError && err.status === HTTP_CONFLICT ? EXAM_MODE_TEXT.importEndExamFirst : EXAM_MODE_TEXT.importFailed;
      state.examScreen = { kind: "em-import", view: { ...state.examScreen.view, error } };
      draw();
      return;
    }
    // The user cancelled or reopened the import while the confirm was pending: leave their screen alone.
    if (gen !== importGen) return;
    importTicket = null;
    await showExamModeProposals();
  };
  /** Toggles one question's untick state on the ready preview; other views are left as they are. */
  const toggleView = (update: (view: ReadyImport) => ReadyImport): void => {
    if (state.examScreen?.kind !== "em-import" || state.examScreen.view.kind !== "ready") return;
    state.examScreen = { kind: "em-import", view: update(state.examScreen.view) };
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

      examModeImport: {
        onFile(file: File) {
          void importFile(file);
        },
        onKeep(position: number) {
          toggleView((view) => ({
            ...view,
            questions: view.questions.map((row) => (row.position === position ? { ...row, kept: !row.kept } : row)),
          }));
        },
        onConfirm() {
          void confirmImport();
        },
        onCancel() {
          importGen += 1;
          importTicket = null;
          state.examScreen = null;
          draw();
        },
      },
    },
    openImport,
    loadExamMode,
    endInFlight: () => examEndInFlight,
  };
}
