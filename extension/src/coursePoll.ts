import type { CourseLink } from "./messages";
import type { PanelState } from "./sidepanelState";
import { COURSE_POLL_INTERVAL_MS, COURSE_POLL_MAX_WAIT_MS } from "./config";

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
 * fails leaves the list as it was; the next tick asks again. After COURSE_POLL_MAX_WAIT_MS since `start` the
 * timer ends with a course still in progress and sets `state.courseWaitEnded`. Once no course is in progress
 * the flag is cleared.
 */
export function coursePoll(deps: { state: PanelState; reload: () => Promise<void>; draw: () => void }): CoursePoll {
  const { state, reload, draw } = deps;
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  let startedAt = 0;

  const stop = (): void => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
  };

  const tick = async (): Promise<void> => {
    if (busy) return;
    if (!courseInProgress(state.courses)) {
      state.courseWaitEnded = false;
      stop();
      return;
    }
    if (Date.now() - startedAt >= COURSE_POLL_MAX_WAIT_MS) {
      stop();
      state.courseWaitEnded = true;
      draw();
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
    if (!courseInProgress(state.courses)) {
      state.courseWaitEnded = false;
      stop();
    }
  };

  return {
    start() {
      if (timer !== undefined || !courseInProgress(state.courses)) return;
      startedAt = Date.now();
      timer = setInterval(() => void tick(), COURSE_POLL_INTERVAL_MS);
    },
    stop,
  };
}
