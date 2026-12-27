import type { Backend } from "./backgroundBackend";
import { CoreHttpError, type CoreClient } from "./coreClient";
import * as examApi from "./coreClientExamMode";
import type { ExamModeSession } from "./coreClientExamMode";
import type { ExamModeFlag, ExamSessionReply } from "./examMode";
import { DEFAULT_RULES } from "./examModeReader";
import { EXAM_RULES_KEY, parseRules, type ExamRule } from "./examModeRules";
import type { StorageArea } from "./tokenStore";

/** HTTP status the core answers when a session is already ended. */
const HTTP_CONFLICT = 409;

/** The core's rules for this page, or the bundled default when the fetch fails or the list is empty. */
async function fetchRules(client: CoreClient): Promise<ExamRule[]> {
  try {
    const rules = parseRules(await examApi.getRules(client));
    return rules.length > 0 ? rules : DEFAULT_RULES;
  } catch {
    return DEFAULT_RULES;
  }
}

/** The exam-mode flag value of a core session; times become epoch milliseconds. */
function examReplyOf(session: ExamModeSession): ExamSessionReply {
  return {
    sessionId: String(session.id),
    startedAt: Date.parse(session.started_at),
    lastActivityAt: Date.parse(session.last_activity_at),
    idleTimeoutSeconds: session.idle_timeout_seconds,
  };
}

/** What the exam-mode calls need from the backend: the signed-in client, the flag and the rescan stop. */
export interface ExamModeDeps {
  examClient(): Promise<CoreClient>;
  examFlag: ExamModeFlag;
  /** Extension storage: exam start writes the rule list here under EXAM_RULES_KEY. */
  storage: StorageArea;
  /** A rescan armed before an exam must not fire into the core during it. */
  stopRescan(): void;
}

/** The exam-mode methods of the Backend, built over the shared deps. */
type ExamModeBackend = Pick<
  Backend,
  | "examModeStart"
  | "examModeEnd"
  | "examModeState"
  | "examModeSaveResult"
  | "examModeProposals"
  | "examModeProposalsWhy"
  | "examModeConfirm"
  | "examModeDismiss"
  | "examModeSignal"
  | "examModePage"
  | "examModeImportStart"
  | "examModeImportPreview"
  | "examModeImportConfirm"
>;

/** Builds the exam-mode methods; the last session id lives here, shared by the calls below. */
export function createExamModeBackend({ examClient, examFlag, storage, stopRescan }: ExamModeDeps): ExamModeBackend {
  // The session this backend started or ended last: result and proposal calls still need its id after end.
  let lastExamSessionId: number | null = null;
  /** Id of the exam session: the flagged one, else the last one this backend ended; null when none. */
  const examSessionId = async (): Promise<number | null> => {
    await examFlag.load();
    const current = examFlag.current();
    if (current !== null) return Number(current.sessionId);
    return lastExamSessionId;
  };
  const requireExamSession = async (): Promise<number> => {
    const sessionId = await examSessionId();
    if (sessionId === null) throw new Error("no exam session");
    return sessionId;
  };
  /** Ends the session on the core; a 409 means the core already ended it, which counts as ended. */
  const endOnCore = async (client: CoreClient, sessionId: number): Promise<void> => {
    try {
      await examApi.endSession(client, sessionId);
    } catch (err) {
      if (!(err instanceof CoreHttpError && err.status === HTTP_CONFLICT)) throw err;
    }
  };

  return {
    async examModeStart(siteHost) {
      const client = await examClient();
      const session = await examApi.startSession(client, siteHost);
      lastExamSessionId = session.id;
      await examFlag.set(examReplyOf(session));
      await storage.set({ [EXAM_RULES_KEY]: await fetchRules(client) });
      stopRescan();
    },

    async examModeEnd() {
      const sessionId = await examSessionId();
      if (sessionId === null) return;
      await endOnCore(await examClient(), sessionId);
      lastExamSessionId = sessionId;
      await examFlag.clear();
    },

    async examModeState() {
      await examFlag.load();
      const current = examFlag.current();
      if (current === null) return null;
      if (examFlag.expired()) {
        // Idle past the timeout: the core session ends once, then the flag clears itself.
        // If the core is unreachable the flag stays, so the next call retries the end.
        const sessionId = Number(current.sessionId);
        await endOnCore(await examClient(), sessionId);
        lastExamSessionId = sessionId;
        await examFlag.clear();
        return null;
      }
      return current;
    },

    async examModeSaveResult(input) {
      await examApi.saveResult(await examClient(), await requireExamSession(), input);
    },

    async examModeProposals() {
      return examApi.listProposals(await examClient(), await requireExamSession());
    },

    async examModeProposalsWhy() {
      return examApi.proposalsWhy(await examClient(), await requireExamSession());
    },

    async examModeConfirm(key, topicId) {
      return examApi.confirmProposal(await examClient(), await requireExamSession(), key, topicId);
    },

    async examModeDismiss(key) {
      return examApi.dismissProposal(await examClient(), await requireExamSession(), key);
    },

    async examModeSignal(sessionId, signal) {
      return examApi.postSignal(await examClient(), sessionId, signal);
    },

    async examModePage(sessionId, text) {
      return examApi.postPage(await examClient(), sessionId, text);
    },

    async examModeImportStart(text) {
      return examApi.postImport(await examClient(), text);
    },

    async examModeImportPreview(ticket) {
      return examApi.getImport(await examClient(), ticket);
    },

    async examModeImportConfirm(ticket, positions) {
      // The imported exam is now the last session: its proposals, confirm and dismiss calls read it.
      const confirmed = await examApi.confirmImport(await examClient(), ticket, positions);
      lastExamSessionId = confirmed.session_id;
      return confirmed;
    },
  };
}
