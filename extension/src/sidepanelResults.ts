import type { GraphConceptOut } from "./coreClient";
import type { ExamResult } from "./coreClientTypes";
import type { PanelMessage, RuntimeLike } from "./messages";
import { openListPicker } from "./overlayBlockMenu";
import type { PanelChromeLike } from "./sidepanelBoot";
import { courseForConcepts } from "./sidepanelCourse";
import { loadMiniQuiz } from "./sidepanelMiniQuiz";
import { isScanPageInfo } from "./sidepanelRows";
import type { PanelState } from "./sidepanelState";
import type { PanelHandlers } from "./types";
import { userMessage } from "./ui/userMessage";

/**
 * The runtime the list picker sends through: the panel's sendMessage, and a successful panel:addToList reports its
 * list name to onAdded. The picker reads no messages, so its listener is a no-op.
 */
function pickListRuntime(api: PanelChromeLike, onAdded: (listName: string) => void): RuntimeLike {
  return {
    onMessage: { addListener: () => undefined },
    sendMessage: async (message: PanelMessage) => {
      const reply = await api.runtime.sendMessage(message);
      if (message.type === "panel:addToList" && reply.ok) onAdded(message.listName);
      return reply;
    },
  };
}

/** The open page's URL from the background's scan page read; null when the read fails or names no page. */
async function openPageUrl(api: PanelChromeLike): Promise<string | null> {
  try {
    const reply = await api.runtime.sendMessage({ type: "panel:scanPage" });
    return reply.ok && isScanPageInfo(reply.data) ? reply.data.url : null;
  } catch {
    return null;
  }
}

interface ResultsDeps {
  api: PanelChromeLike;
  state: PanelState;
  send: <T>(message: PanelMessage) => Promise<T>;
  draw: () => void;
  /** Counts the tab changes so far; Quiz me on This page compares it before and after its page read. */
  tabChanges: () => number;
  closeExam: () => void;
  openCourse: (courseId: number) => Promise<void>;
}

/** Results handlers: the exam entry and result screens, Quiz me on This page, the list picker and the graph concept read. */
export function resultsHandlers(
  deps: ResultsDeps,
): Pick<PanelHandlers, "examEntry" | "examResult" | "onScanQuiz" | "pickList" | "onGraphConcept"> {
  const { api, state, send, draw, tabChanges, closeExam, openCourse } = deps;
  return {
    examEntry: {
      async onSave(input) {
        // The score field is a percentage from 0 to 100 ("85"); the core takes a fraction from 0 to 1.
        // A blank score is refused: Number("") is 0, which would store a 0% result.
        const trimmed = input.score.trim();
        const percent = trimmed === "" ? Number.NaN : Number(trimmed);
        if (!Number.isFinite(percent) || percent < 0 || percent > 100 || input.date === "") {
          throw new Error("invalid exam result");
        }
        const payload = JSON.stringify({
          origin: "page",
          taken_at: `${input.date}T00:00:00Z`,
          passed: input.passed,
          score: percent / 100,
          concepts: [],
        });
        const result = await send<ExamResult>({
          type: "panel:importExamResult",
          payload,
        });
        state.examScreen = { kind: "result", result };
        draw();
      },
      onCancel: closeExam,
    },

    examResult: {
      // Back leaves the result without marking anything; the settings home shows again.
      onBack: closeExam,
      // Opens the first listed course that covers a wrong concept, through the Goals tab's open path.
      // On success the Goals tab shows the course page; a refused open keeps the result with its message.
      onOpenItems(conceptIds) {
        const course = courseForConcepts(state.courses, conceptIds);
        if (course === undefined) return;
        const shown = state.examScreen?.kind === "result" ? state.examScreen : null;
        // The result is only touched while it is still the one on screen.
        const stillShown = (): boolean =>
          shown !== null && state.examScreen?.kind === "result" && state.examScreen.result === shown.result;
        openCourse(course.id).then(
          () => {
            if (!stillShown()) return;
            state.tab = "tracks";
            state.trackScreen = null;
            state.examScreen = null;
            state.courseGenerate = false;
            state.listScreen = null;
            state.settingsPage = null;
            draw();
          },
          (err: unknown) => {
            if (shown === null || !stillShown()) return;
            state.examScreen = { ...shown, openError: userMessage(err) };
            draw();
          },
        );
      },
      onConfirm(conceptIds) {
        const shown = state.examScreen;
        if (shown?.kind !== "result") return;
        // A refused confirm keeps the result screen with an error line; Done can be pressed again.
        void send<ExamResult>({
          type: "panel:confirmExamResult",
          resultId: shown.result.id,
          conceptIds,
        }).then(closeExam, () => {
          state.examScreen = {
            kind: "result",
            result: shown.result,
            confirmFailed: true,
          };
          draw();
        });
      },
    },

    // Quiz me on This page loads the mini quiz for the open page and draws its run there; Retry keeps the page scope.
    async onScanQuiz() {
      const changesBefore = tabChanges();
      const pageUrl = await openPageUrl(api);
      // The tab changed while the page was read (even one still loading its reply): the quiz belongs to the old tab, so no run starts.
      if (tabChanges() !== changesBefore) return;
      if (pageUrl === null) {
        // No open page to scope the quiz: the error banner shows while any open reviewQuiz run is not cleared, so Retry cannot open a scopeless quiz over the rows.
        state.status = { kind: "error", reason: "failed" };
        draw();
        return;
      }
      await loadMiniQuiz(state, send, draw, { kind: "page", pageUrl });
    },

    // Add to list rows and Learn the N new: the list picker sends panel:addToList through the panel's runtime.
    pickList: (body, conceptIds, close, onAdded) =>
      openListPicker(body.ownerDocument, pickListRuntime(api, onAdded), body, conceptIds, close),

    onGraphConcept(conceptId: number): Promise<GraphConceptOut> {
      return send<GraphConceptOut>({ type: "panel:graphConcept", conceptId });
    },
  };
}
