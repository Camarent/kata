import type { CheckAnswerOut, OutlineIn, PathOut } from "./coreClientPath";
import type { PanelHandlers } from "./types";
import type { CoursePathState, PanelState } from "./sidepanelState";
import type { PanelChromeLike } from "./sidepanelBoot";
import { COURSE_POLL_INTERVAL_MS, COURSE_POLL_MAX_WAIT_MS } from "./config";
import { panelSend } from "./panelSend";

/** The path handlers of the Goals tab's path screens; each keeps its view flags in `state.coursePath`. */
type PathHandlerKey =
  | "onOpenPath"
  | "onClosePath"
  | "onRetryPath"
  | "onPlanPath"
  | "onSaveOutline"
  | "onStartPath"
  | "onEditOutline"
  | "onCancelOutline"
  | "onOpenLesson"
  | "onAnswerCheck";

interface PathHandlerDeps {
  api: Pick<PanelChromeLike, "runtime">;
  state: PanelState;
  draw: () => void;
  /** Reads the open lower questions again after a check answer on a known concept. */
  loadLowerQuestions?: () => Promise<void>;
}

/** True while the path still builds on the site or a lesson is being written: the path is read again until it is not. */
function pathInProgress(path: PathOut | undefined): boolean {
  if (path === undefined) return false;
  return path.publish_state === "queued" || path.publish_state === "building" || path.lessons.some((lesson) => lesson.status === "generating");
}

/**
 * The path handlers: open, read, plan, save, start, lesson and check calls. Each call sends its panel message and
 * keeps the answered path in `state.coursePath`. A reply for a path that was closed or replaced is dropped.
 * While the open path is in progress, it is read again every COURSE_POLL_INTERVAL_MS until it is not, the path is
 * closed, or COURSE_POLL_MAX_WAIT_MS has passed (then `waitEnded` is set).
 */
export function pathHandlers(deps: PathHandlerDeps): Pick<PanelHandlers, PathHandlerKey> {
  const { api, state, draw, loadLowerQuestions } = deps;
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  let startedAt = 0;

  const stopPoll = (): void => {
    if (timer === undefined) return;
    clearInterval(timer);
    timer = undefined;
  };

  /**
   * Reads the path of `entry` into it. A failed read sets `loadFailed` only when no path is shown yet.
   * The callers drop the draw and the poll when `entry` is no longer the open one.
   */
  const readInto = async (entry: CoursePathState): Promise<void> => {
    try {
      const path = await panelSend<PathOut>(api, { type: "panel:path", courseId: entry.courseId });
      entry.path = path;
      entry.loadFailed = false;
    } catch {
      entry.loadFailed = entry.path === undefined;
    }
  };

  const tick = async (entry: CoursePathState): Promise<void> => {
    if (busy) return;
    if (state.coursePath !== entry || !pathInProgress(entry.path)) {
      stopPoll();
      return;
    }
    if (Date.now() - startedAt >= COURSE_POLL_MAX_WAIT_MS) {
      stopPoll();
      entry.waitEnded = true;
      draw();
      return;
    }
    busy = true;
    try {
      await readInto(entry);
    } finally {
      busy = false;
    }
    if (state.coursePath !== entry) return;
    draw();
    if (!pathInProgress(entry.path)) stopPoll();
  };

  const startPoll = (entry: CoursePathState): void => {
    stopPoll();
    if (!pathInProgress(entry.path)) return;
    startedAt = Date.now();
    timer = setInterval(() => void tick(entry), COURSE_POLL_INTERVAL_MS);
  };

  /** Reads the open path again (first open, Try again, Check again) and polls it while it is in progress. */
  const readOpen = async (): Promise<void> => {
    const entry = state.coursePath;
    if (!entry) return;
    entry.waitEnded = false;
    entry.loadFailed = false;
    draw();
    await readInto(entry);
    if (state.coursePath !== entry) return;
    draw();
    startPoll(entry);
  };

  /** The open path for a lesson or outline call; the screens only call while a path is open. */
  const openEntry = (): CoursePathState => {
    const entry = state.coursePath;
    if (!entry) throw new Error("No course path is open.");
    return entry;
  };

  /** Sets the answered path into the entry when it is still the open one, and polls it while it is in progress. */
  const keepPath = (entry: CoursePathState, path: PathOut): void => {
    if (state.coursePath !== entry) return;
    entry.path = path;
    startPoll(entry);
  };

  return {
    onOpenPath: async (courseId: number) => {
      stopPoll();
      state.coursePath = { courseId };
      await readOpen();
    },
    onClosePath: () => {
      stopPoll();
      state.coursePath = null;
      draw();
    },
    onRetryPath: readOpen,
    onPlanPath: async (trackId: number, goalId: number) => {
      const before = state.coursePath;
      const path = await panelSend<PathOut>(api, { type: "panel:planPath", trackId, goalId });
      if (state.coursePath !== before) return;
      stopPoll();
      const entry: CoursePathState = { courseId: path.course_id, path };
      state.coursePath = entry;
      draw();
      startPoll(entry);
    },
    onSaveOutline: async (outline: OutlineIn) => {
      const entry = openEntry();
      const path = await panelSend<PathOut>(api, { type: "panel:saveOutline", courseId: entry.courseId, input: outline });
      if (state.coursePath !== entry) return;
      entry.editing = false;
      keepPath(entry, path);
      draw();
    },
    onStartPath: async () => {
      const entry = openEntry();
      const path = await panelSend<PathOut>(api, { type: "panel:startPath", courseId: entry.courseId });
      if (state.coursePath !== entry) return;
      entry.editing = false;
      keepPath(entry, path);
      draw();
    },
    onEditOutline: () => {
      openEntry().editing = true;
      draw();
    },
    onCancelOutline: () => {
      openEntry().editing = false;
      draw();
    },
    onOpenLesson: async (lessonId: number) => {
      const entry = openEntry();
      const path = await panelSend<PathOut>(api, { type: "panel:openLesson", courseId: entry.courseId, lessonId });
      keepPath(entry, path);
      return path;
    },
    onAnswerCheck: async (lessonId: number, question: number, choice: number) => {
      const entry = openEntry();
      const answer = await panelSend<CheckAnswerOut>(api, {
        type: "panel:answerCheck",
        courseId: entry.courseId,
        lessonId,
        input: { question, choice },
      });
      keepPath(entry, answer.path);
      if (answer.state === "known") await loadLowerQuestions?.();
      return answer;
    },
  };
}
