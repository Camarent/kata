import { dailyApi } from "./cardRequests";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { PanelState } from "./sidepanelState";
import type { PanelHandlers } from "./types";
import { studyMessage } from "./ui/userMessage";

/**
 * Today tab read: the daily item count through the daily API, plus the tracks so the no-goals rule fires
 * on a fresh open, before Goals ever opened in the session. Exam mode on, or its read failed, sends no daily read;
 * a failed daily read keeps its error text for the tab. The read's next step, when it names one, is kept for the tab.
 */
export async function loadToday(api: PanelChromeLike, state: PanelState, loadTracks: () => Promise<void>): Promise<void> {
  if (state.examMode === true || state.examReadFailed === true) {
    state.today = {};
    return;
  }
  // Unset while the reads run, so the tab claims nothing from an earlier or skipped read.
  state.today = undefined;
  await loadTracks();
  try {
    const daily = await dailyApi(api.runtime).getStudyDaily();
    state.today = { dailyDue: daily.items.length, nextStep: daily.next_step ?? undefined };
  } catch (err) {
    state.today = { dailyError: studyMessage(err) };
  }
}

interface TodayDeps {
  api: PanelChromeLike;
  state: PanelState;
  draw: () => void;
  reloadTracks: () => Promise<void>;
}

/** The Today tab's daily session handlers: Start opens the session, Back ends it and reads the count again. */
export function todayHandlers(deps: TodayDeps): Pick<PanelHandlers, "onStartDaily" | "onEndDaily"> {
  const { api, state, draw, reloadTracks } = deps;
  return {
    async onStartDaily() {
      state.todaySession = true;
      draw();
    },
    async onEndDaily() {
      // Back ends the session and reads the count again, so the suggestion shows the current number.
      state.todaySession = false;
      await loadToday(api, state, reloadTracks);
      draw();
    },
  };
}
