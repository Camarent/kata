import { dailyApi } from "./cardRequests";
import { markActed } from "./reminder";
import type { PanelChromeLike } from "./sidepanelBoot";
import type { PanelState } from "./sidepanelState";
import type { PanelHandlers } from "./types";
import { studyMessage } from "./ui/userMessage";
import type { StorageArea } from "./tokenStore";

/** Local storage key of the time the weekly pace card was last dismissed (ms since epoch). */
export const PACE_DISMISSED_KEY = "paceDismissedAt";

/** The stored dismissal time; null when never dismissed or the stored value is not a number. */
export async function loadPaceDismissedAt(area: StorageArea): Promise<number | null> {
  const stored = (await area.get(PACE_DISMISSED_KEY))[PACE_DISMISSED_KEY];
  return typeof stored === "number" ? stored : null;
}

/** Stores the dismissal time of the weekly pace card. */
export async function savePaceDismissedAt(area: StorageArea, now: number): Promise<void> {
  await area.set({ [PACE_DISMISSED_KEY]: now });
}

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
  /** The clock the dismissal time is read from (ms since epoch). */
  now: () => number;
}

/**
 * The Today tab's handlers: Start opens the daily session and marks the reminder acted, Back ends it and reads the count again,
 * Got it hides the weekly pace card for a week and stores when it was dismissed.
 */
export function todayHandlers(
  deps: TodayDeps,
): Pick<PanelHandlers, "onStartDaily" | "onEndDaily" | "onPaceGotIt"> {
  const { api, state, draw, reloadTracks, now } = deps;
  return {
    async onPaceGotIt() {
      const dismissedAt = now();
      await savePaceDismissedAt(api.storage.local, dismissedAt);
      state.paceDismissedAt = dismissedAt;
      draw();
    },
    async onStartDaily() {
      state.todaySession = true;
      draw();
      // Starting the session answers the reminder, so it is not counted as ignored.
      // A failed write is logged, as the card path does: the session is open already, and the panel button does not await it.
      await markActed(api.storage.local, now()).catch((err: unknown) => console.error(err));
    },
    async onEndDaily() {
      // Back ends the session and reads the count again, so the suggestion shows the current number.
      state.todaySession = false;
      await loadToday(api, state, reloadTracks);
      draw();
    },
  };
}
