import type { Backend, SummaryAnswer } from "./backgroundBackend";
import type { ConceptScanError } from "./conceptScan";
import type { ScanResult } from "./scanSession";
import type { CourseConcept } from "./coreClientCourses";
import type { TopicOverview, Joke, JokeSource, MiniQuestion } from "./coreClientTypes";
import type { ModelhostResult } from "./messages";
import type { MiniQuizAnswerOut, MiniQuizScope } from "./coreClientTracks";
import type { CheckAnswerOut, CheckIn, OutlineIn, PathOut } from "./coreClientPath";
import { CoreHttpError } from "./coreClientErrors";

/** The one question the gate asks: is an exam session on? `ExamModeFlag` satisfies it. */
interface ExamFlagLike {
  isOn(): boolean;
  /** Settles when a fail-closed flag has read storage; a flag that needs no load has none. */
  whenLoaded?(): Promise<void>;
}

/**
 * Fails closed: reports exam mode on until `load()` has read storage once, and for good when it fails.
 * The service worker registers its listeners at once, so messages can arrive before the load ends.
 * `whenLoaded()` settles when that load has ended, also when it failed.
 */
export function failClosedFlag(flag: ExamFlagLike & { load(): Promise<void> }): ExamFlagLike & { load(): Promise<void> } {
  let ready = false;
  let settle: () => void = () => undefined;
  const loaded = new Promise<void>((resolve) => (settle = resolve));
  return {
    isOn: () => !ready || flag.isOn(),
    async load() {
      try {
        await flag.load();
        ready = true;
      } finally {
        settle();
      }
    },
    whenLoaded: () => loaded,
  };
}

/** Error text of a concept scan refused during an exam; its code `exam_mode` picks the panel copy. */
const SCAN_REFUSED = "exam mode is on";
export const EXAM_MODE_CODE = "exam_mode";
/** Status a refused mini quiz answer carries: the core is not called, so the refusal is local. */
const EXAM_MODE_STATUS = 403;

/**
 * Wraps the backend so every method that starts a scan, hint, quiz, summary or model job
 * answers its empty or no-op value while exam mode is on, and a path method throws the refusal instead,
 * since a path has no empty value. The core is not called then.
 * Session, exam-mode and mark methods are never gated; they pass through unchanged.
 */
export function gateBackend(backend: Backend, flag: ExamFlagLike): Backend {
  return {
    ...backend,
    async scan(): Promise<ScanResult[]> {
      return flag.isOn() ? [] : backend.scan();
    },
    async scanConcepts(signal?: AbortSignal) {
      if (flag.isOn()) return { error: SCAN_REFUSED, code: EXAM_MODE_CODE } satisfies ConceptScanError;
      return backend.scanConcepts(signal);
    },
    async scanChangedParts(signal?: AbortSignal) {
      if (flag.isOn()) return { error: SCAN_REFUSED, code: EXAM_MODE_CODE } satisfies ConceptScanError;
      return backend.scanChangedParts(signal);
    },
    pageMutated(tabId: number): void {
      if (!flag.isOn()) backend.pageMutated(tabId);
    },
    async pageReady(tabId: number, url: string): Promise<void> {
      // Sent once per page load, and it may be what woke the worker: a closed gate here would lose it.
      await flag.whenLoaded?.();
      if (!flag.isOn()) await backend.pageReady(tabId, url);
    },
    tabNavigated(tabId: number, url?: string): void {
      if (!flag.isOn()) backend.tabNavigated(tabId, url);
    },
    async autoScanPage(tabId: number, url: string) {
      return flag.isOn() ? undefined : backend.autoScanPage(tabId, url);
    },
    async storedScan(url: string): Promise<boolean> {
      return flag.isOn() ? false : backend.storedScan(url);
    },
    async topicOverview(topicId: number): Promise<TopicOverview> {
      if (flag.isOn()) return { topicId, area: "", topic: "", counts: { new: 0, learning: 0, known: 0 }, concepts: [] };
      return backend.topicOverview(topicId);
    },
    async miniQuiz(scope?: MiniQuizScope): Promise<MiniQuestion[]> {
      return flag.isOn() ? [] : backend.miniQuiz(scope);
    },
    async miniQuizAnswer(questionId: number, choice: number): Promise<MiniQuizAnswerOut> {
      if (flag.isOn()) throw new CoreHttpError(EXAM_MODE_STATUS, EXAM_MODE_CODE);
      return backend.miniQuizAnswer(questionId, choice);
    },
    async addQuizSource(url: string): Promise<number> {
      if (flag.isOn()) throw new CoreHttpError(EXAM_MODE_STATUS, EXAM_MODE_CODE);
      return backend.addQuizSource(url);
    },
    async requestSummary(url: string, text: string): Promise<SummaryAnswer> {
      return flag.isOn() ? { status: "done", summary: "" } : backend.requestSummary(url, text);
    },
    async cachedSummary(url: string, textSha256: string): Promise<string | null> {
      return flag.isOn() ? null : backend.cachedSummary(url, textSha256);
    },
    async nextJoke(): Promise<Joke | null> {
      return flag.isOn() ? null : backend.nextJoke();
    },
    async listJokeSources(): Promise<JokeSource[]> {
      return flag.isOn() ? [] : backend.listJokeSources();
    },
    async modelhost(request): Promise<ModelhostResult> {
      return flag.isOn() ? "pending" : backend.modelhost(request);
    },
    async createCourse(title: string, listId?: number): Promise<void> {
      if (!flag.isOn()) await backend.createCourse(title, listId);
    },
    async regenerateCourse(courseId: number): Promise<void> {
      if (!flag.isOn()) await backend.regenerateCourse(courseId);
    },
    async courseConcepts(courseId: number): Promise<CourseConcept[]> {
      return flag.isOn() ? [] : backend.courseConcepts(courseId);
    },
    // Path methods answer a path, and a path has no empty value: refused with the mini quiz status.
    async planPath(trackId: number, goalId: number): Promise<PathOut> {
      if (flag.isOn()) throw new CoreHttpError(EXAM_MODE_STATUS, EXAM_MODE_CODE);
      return backend.planPath(trackId, goalId);
    },
    async getPath(courseId: number): Promise<PathOut> {
      if (flag.isOn()) throw new CoreHttpError(EXAM_MODE_STATUS, EXAM_MODE_CODE);
      return backend.getPath(courseId);
    },
    async saveOutline(courseId: number, outline: OutlineIn): Promise<PathOut> {
      if (flag.isOn()) throw new CoreHttpError(EXAM_MODE_STATUS, EXAM_MODE_CODE);
      return backend.saveOutline(courseId, outline);
    },
    async startPath(courseId: number): Promise<PathOut> {
      if (flag.isOn()) throw new CoreHttpError(EXAM_MODE_STATUS, EXAM_MODE_CODE);
      return backend.startPath(courseId);
    },
    async openLesson(courseId: number, lessonId: number): Promise<PathOut> {
      if (flag.isOn()) throw new CoreHttpError(EXAM_MODE_STATUS, EXAM_MODE_CODE);
      return backend.openLesson(courseId, lessonId);
    },
    async answerCheck(courseId: number, lessonId: number, input: CheckIn): Promise<CheckAnswerOut> {
      if (flag.isOn()) throw new CoreHttpError(EXAM_MODE_STATUS, EXAM_MODE_CODE);
      return backend.answerCheck(courseId, lessonId, input);
    },
  };
}

/**
 * The content-side gate: which page features may run. All are allowed only while exam mode is off.
 * The content-side gate task reads these; no content file uses them in this change.
 */
export function contentGate(flag: ExamFlagLike) {
  return {
    highlightAllowed: (): boolean => !flag.isOn(),
    overlayAllowed: (): boolean => !flag.isOn(),
    jokeAllowed: (): boolean => !flag.isOn(),
    quizPinAllowed: (): boolean => !flag.isOn(),
  };
}
