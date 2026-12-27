import type { CourseLink } from "./messages";
import type { PanelState } from "./sidepanelState";
import { COURSE_POLL_INTERVAL_MS } from "./config";

/** The Courses list poll: `start` runs it while a listed course is in progress, `stop` ends its timer. */
export interface CoursePoll {
  start(): void;
  stop(): void;
}

/** True while a listed course is still being built: queued or running. */
export function courseInProgress(courses: readonly CourseLink[] | undefined): boolean {
  return (courses ?? []).some((course) => course.state === "queued" || course.state === "running");
}

/**
 * Reloads the Courses list every COURSE_POLL_INTERVAL_MS while a listed course is queued or running, then redraws.
 * The timer ends once no course is in progress, or when `stop` is called (the page closes). A reload that
 * fails leaves the list as it was; the next tick asks again.
 */
export function coursePoll(deps: { state: PanelState; reload: () => Promise<void>; draw: () => void }): CoursePoll {
  const { state, reload, draw } = deps;
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;

  const stop = (): void => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
  };

  const tick = async (): Promise<void> => {
    if (busy) return;
    if (!courseInProgress(state.courses)) {
      stop();
      return;
    }
    busy = true;
    try {
      await reload();
      draw();
    } catch {
      // The reload failed (the background did not answer): the list stays as it was and the next tick asks again.
    } finally {
      busy = false;
    }
    if (!courseInProgress(state.courses)) stop();
  };

  return {
    start() {
      if (timer !== undefined || !courseInProgress(state.courses)) return;
      timer = setInterval(() => void tick(), COURSE_POLL_INTERVAL_MS);
    },
    stop,
  };
}
