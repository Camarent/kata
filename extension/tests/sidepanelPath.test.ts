import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COURSE_POLL_INTERVAL_MS, COURSE_POLL_MAX_WAIT_MS } from "../src/config";
import { createPublishBackend } from "../src/backgroundBackendPublish";
import type { Backend } from "../src/backgroundBackendTypes";
import { handlePanelMessage } from "../src/backgroundPanel";
import { CoreClient } from "../src/coreClient";
import type { CheckAnswerOut, PathOut } from "../src/coreClientPath";
import type { Schemas } from "../src/generated/coreApi";
import type { ChromeLike, CourseLink, PanelMessage, PanelReply } from "../src/messages";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import { renderGoalsCourses } from "../src/sidepanelCoursesView";
import { clearPanelSession } from "../src/sidepanelHandlers";
import { pathHandlers } from "../src/sidepanelPath";
import type { PanelState } from "../src/sidepanelState";
import type { PanelHandlers } from "../src/types";
import { COURSE_ACTION_TEXT } from "../src/ui/courseStrings";
import { PATH_COPY } from "../src/ui/panel/pathCopy";
import { COURSES_TAB_TEXT, COURSE_WAIT_COPY } from "../src/ui/strings";
import { fakeCoreFetch } from "./helpers/coreMocks";

vi.mock("../src/ui/confirm", () => ({ askConfirm: vi.fn(async () => true) }));

const COURSE_ID = 7;

/** A path as the core sends it: accepted, published, with the given lessons. */
function pathOut(overrides: Partial<PathOut> = {}): PathOut {
  return {
    accepted: true,
    course_id: COURSE_ID,
    goal_id: 3,
    lessons: [],
    next_lesson_id: null,
    open_url: "https://site.example/course",
    publish_state: "ready",
    title: "Algebra path",
    ...overrides,
  };
}

/** One lesson of a path in the given state. */
function lesson(status: PathOut["lessons"][number]["status"]): PathOut["lessons"][number] {
  return { check: [], concepts: [], error: null, id: 11, status, title: "Sets" };
}

/** A Goals-tab row of a path course in the given build state. */
function pathRow(state: CourseLink["state"] = "ready"): CourseLink {
  return { id: COURSE_ID, title: "Algebra path", version: 1, state, kind: "path" };
}

function panelState(overrides: Partial<PanelState>): PanelState {
  return { session: null, status: { kind: "idle" }, ...overrides };
}

function ok(data?: unknown): PanelReply {
  return data === undefined ? { ok: true } : { ok: true, data };
}

/** A fake background: `reply` answers each panel message; every message is recorded by the mock. */
function fakeApi(reply: (message: PanelMessage) => PanelReply | Promise<PanelReply>) {
  const sendMessage = vi.fn(async (message: PanelMessage) => reply(message));
  const api = { runtime: { sendMessage } } as unknown as Pick<PanelChromeLike, "runtime">;
  return { api, sendMessage };
}

/** Path handlers over a state, plus the other course handlers the screens call, as typed fakes. */
function build(state: PanelState, reply: (message: PanelMessage) => PanelReply | Promise<PanelReply>, loadLowerQuestions?: () => Promise<void>) {
  const draw = vi.fn();
  const { api, sendMessage } = fakeApi(reply);
  const paths = pathHandlers({ api, state, draw, loadLowerQuestions });
  // The course handlers the path screens call are fakes here: only their calls are checked.
  const handlers = {
    ...paths,
    onOpenCoursePreview: vi.fn(async () => undefined),
    onOpenCourse: vi.fn(async () => undefined),
    onDeleteCourse: vi.fn(async () => undefined),
  } as unknown as PanelHandlers;
  return { handlers, sendMessage, draw };
}

/** The Goals-tab rows the panel gets for one path course in this publish state, through the real course list call. */
async function listedRows(publishState: string): Promise<CourseLink[]> {
  const course: Schemas["CourseOut"] = {
    id: COURSE_ID,
    title: "Algebra path",
    version: 1,
    kind: "path",
    status: "ready",
    publish_state: publishState,
    error: null,
    open_url: null,
    created_at: "2027-01-01T00:00:00Z",
    updated_at: "2027-01-01T00:00:00Z",
    concept_ids: [],
  };
  const client = new CoreClient({
    baseUrl: "http://127.0.0.1:8080",
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl: fakeCoreFetch({
      "GET /v1/courses": () => ({ items: [course], limit: 20, next_before_id: null, total: 1 }),
    }),
  });
  const backend = createPublishBackend({
    api: {} as ChromeLike,
    requireSession: async () => ({ baseUrl: "http://127.0.0.1:8080" }),
    clientFor: () => client,
  });
  // Only the course methods are needed for panel:courses.
  const reply = await handlePanelMessage(backend as Backend, { type: "panel:courses" });
  if (!reply.ok) throw new Error(reply.error);
  return (reply.data as { items: CourseLink[] }).items;
}

/** The button of `root` with this text; the test fails when there is none. */
function buttonNamed(root: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll("button")).find((button) => button.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** The texts of the alert lines of `root` that have a text. */
function alertTexts(root: ParentNode): string[] {
  return Array.from(root.querySelectorAll('[role="alert"]'))
    .map((line) => line.textContent)
    .filter((text) => text !== "");
}

/** Lets the pending promise chain of a click run to its end (real timers only). */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("path screens in the Goals tab", () => {
  it("opens a path row with panel:path and shows its lessons screen", async () => {
    const state = panelState({ courses: [pathRow()] });
    const { handlers, sendMessage } = build(state, (message) => ok(message.type === "panel:path" ? pathOut() : undefined));
    const root = renderGoalsCourses(state, handlers).element;
    buttonNamed(root, COURSES_TAB_TEXT.openCourse).click();
    await settle();
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:path", courseId: COURSE_ID });
    expect(renderGoalsCourses(state, handlers).element.querySelector(".path-lessons")).not.toBeNull();
  });

  it("opens a drill course row as before, with the course preview", async () => {
    const state = panelState({ courses: [{ ...pathRow(), kind: "drill" }] });
    const { handlers, sendMessage } = build(state, () => ok());
    buttonNamed(renderGoalsCourses(state, handlers).element, COURSES_TAB_TEXT.openCourse).click();
    await settle();
    expect(handlers.onOpenCoursePreview).toHaveBeenCalledWith(COURSE_ID);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("Read on the course site calls onOpenCourse with the course id", async () => {
    const path = pathOut({ lessons: [lesson("ready")] });
    const state = panelState({ coursePath: { courseId: COURSE_ID, path } });
    const { handlers } = build(state, () => ok());
    buttonNamed(renderGoalsCourses(state, handlers).element, PATH_COPY.lessons.readLesson).click();
    await settle();
    expect(handlers.onOpenCourse).toHaveBeenCalledWith(COURSE_ID);
  });

  it("shows the outline, not the lessons, for a path that is not accepted", () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut({ accepted: false }) } });
    const { handlers } = build(state, () => ok());
    const element = renderGoalsCourses(state, handlers).element;
    expect(element.querySelector(".path-outline")).not.toBeNull();
    expect(element.querySelector(".path-lessons")).toBeNull();
  });

  it("drops the answer of a path that was closed before it came: no further draw", async () => {
    const state = panelState({ courses: [pathRow()] });
    let release: (reply: PanelReply) => void = () => undefined;
    const { handlers, draw } = build(state, () => new Promise<PanelReply>((resolve) => (release = resolve)));
    const opening = handlers.onOpenPath(COURSE_ID);
    handlers.onClosePath();
    const draws = draw.mock.calls.length;
    release(ok(pathOut({ publish_state: "building" })));
    await opening;
    expect(draw.mock.calls.length).toBe(draws);
    expect(state.coursePath).toBeNull();
  });

  it("drops a planned path that came after another path was opened", async () => {
    const state = panelState({});
    let release: (reply: PanelReply) => void = () => undefined;
    const { handlers } = build(state, (message) =>
      message.type === "panel:planPath" ? new Promise<PanelReply>((resolve) => (release = resolve)) : ok(pathOut({ course_id: 8 })),
    );
    const planning = handlers.onPlanPath(2, 3);
    await handlers.onOpenPath(8);
    release(ok(pathOut()));
    await planning;
    expect(state.coursePath?.courseId).toBe(8);
  });

  it("sends panel:openLesson and keeps the lesson's path in the state", async () => {
    const answered = pathOut({ accepted: true });
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut() } });
    const { handlers, sendMessage } = build(state, () => ok(answered));
    await expect(handlers.onOpenLesson(11)).resolves.toEqual(answered);
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:openLesson", courseId: COURSE_ID, lessonId: 11 });
    expect(state.coursePath?.path).toEqual(answered);
  });

  it("sends panel:answerCheck with the question and choice and keeps the answered path", async () => {
    const answer: CheckAnswerOut = { correct: true, path: pathOut({ title: "after" }), right_index: 1, state: "learning" };
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut() } });
    const { handlers, sendMessage } = build(state, () => ok(answer));
    await expect(handlers.onAnswerCheck(11, 4, 2)).resolves.toEqual(answer);
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:answerCheck",
      courseId: COURSE_ID,
      lessonId: 11,
      input: { question: 4, choice: 2 },
    });
    expect(state.coursePath?.path?.title).toBe("after");
  });

  it("reloads the lower questions after a check answer on a known concept", async () => {
    const loadLowerQuestions = vi.fn(async () => undefined);
    const answer: CheckAnswerOut = { correct: false, path: pathOut(), right_index: 0, state: "known" };
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut() } });
    const { handlers } = build(state, () => ok(answer), loadLowerQuestions);
    await handlers.onAnswerCheck(11, 4, 2);
    expect(loadLowerQuestions).toHaveBeenCalledTimes(1);
  });

  it("does not reload the lower questions after a check answer that leaves the concept learning", async () => {
    const loadLowerQuestions = vi.fn(async () => undefined);
    const answer: CheckAnswerOut = { correct: false, path: pathOut(), right_index: 0, state: "learning" };
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut() } });
    const { handlers } = build(state, () => ok(answer), loadLowerQuestions);
    await handlers.onAnswerCheck(11, 4, 2);
    expect(loadLowerQuestions).not.toHaveBeenCalled();
  });

  it("shows a loading line while the path is read", () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID } });
    const { handlers } = build(state, () => new Promise<PanelReply>(() => undefined));
    void handlers.onOpenPath(COURSE_ID);
    const element = renderGoalsCourses(state, handlers).element;
    expect(element.textContent).toContain("Loading the course path.");
  });

  it("shows a failed load with Try again, and Try again reads the path once more", async () => {
    let fail = true;
    const state = panelState({ coursePath: { courseId: COURSE_ID } });
    const { handlers, sendMessage } = build(state, () => (fail ? { ok: false, error: "down" } : ok(pathOut())));
    await handlers.onRetryPath();
    expect(state.coursePath?.loadFailed).toBe(true);
    const failed = renderGoalsCourses(state, handlers).element;
    expect(failed.textContent).toContain("The course path could not be loaded.");
    fail = false;
    buttonNamed(failed, "Try again").click();
    await settle();
    expect(sendMessage).toHaveBeenLastCalledWith({ type: "panel:path", courseId: COURSE_ID });
    expect(state.coursePath?.path).toEqual(pathOut());
  });

  it("calls Remove course through onDeleteCourse and goes back to the Goals list", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut() } });
    const { handlers } = build(state, () => ok());
    buttonNamed(renderGoalsCourses(state, handlers).element, PATH_COPY.lessons.removeCourse).click();
    await settle();
    expect(handlers.onDeleteCourse).toHaveBeenCalledWith(COURSE_ID);
    expect(state.coursePath).toBeNull();
  });

  it("Remove course on a path screen that failed to load deletes the course and closes the path", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID, loadFailed: true } });
    const { handlers } = build(state, () => ok());
    buttonNamed(renderGoalsCourses(state, handlers).element, PATH_COPY.lessons.removeCourse).click();
    await settle();
    expect(handlers.onDeleteCourse).toHaveBeenCalledWith(COURSE_ID);
    expect(state.coursePath).toBeNull();
  });

  it("Remove course on a path row deletes the course, so a path with no goal leaves the list", async () => {
    const state = panelState({ courses: [pathRow()] });
    const { handlers } = build(state, () => ok());
    buttonNamed(renderGoalsCourses(state, handlers).element, PATH_COPY.lessons.removeCourse).click();
    await settle();
    expect(handlers.onDeleteCourse).toHaveBeenCalledWith(COURSE_ID);
  });

  it("Read on the course site shows a refused open in the alert line", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut({ lessons: [lesson("ready")] }) } });
    const { handlers } = build(state, () => ok());
    handlers.onOpenCourse = vi.fn(async () => {
      throw new Error(COURSES_TAB_TEXT.notPublished);
    });
    const root = renderGoalsCourses(state, handlers).element;
    buttonNamed(root, PATH_COPY.lessons.readLesson).click();
    await settle();
    expect(alertTexts(root)).toEqual([COURSE_ACTION_TEXT.notReady]);
  });

  it("Read on the course site with the core down says so in the alert line and opens nothing", async () => {
    const downLink = { serverUp: false } as unknown as PanelState["link"];
    const state = panelState({
      link: downLink,
      coursePath: { courseId: COURSE_ID, path: pathOut({ lessons: [lesson("ready")] }) },
    });
    const { handlers } = build(state, () => ok());
    const root = renderGoalsCourses(state, handlers).element;
    buttonNamed(root, PATH_COPY.lessons.readLesson).click();
    await settle();
    expect(alertTexts(root)).toEqual([PATH_COPY.serverDown]);
    expect(handlers.onOpenCourse).not.toHaveBeenCalled();
  });

  it("Start exam calls onOpenCourse with the course id", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut() } });
    const { handlers } = build(state, () => ok());
    buttonNamed(renderGoalsCourses(state, handlers).element, PATH_COPY.lessons.startExam).click();
    await settle();
    expect(handlers.onOpenCourse).toHaveBeenCalledWith(COURSE_ID);
  });

  it("Back closes the path and shows the Goals tab again", () => {
    const state = panelState({ courses: [pathRow()], coursePath: { courseId: COURSE_ID, path: pathOut() } });
    const { handlers } = build(state, () => ok());
    buttonNamed(renderGoalsCourses(state, handlers).element, "Back").click();
    expect(state.coursePath).toBeNull();
  });

  it("drops the open path when the panel session is cleared", () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut() } });
    clearPanelSession(state);
    expect(state.coursePath).toBeNull();
  });

  it("sends panel:planPath for the goal and opens the path the core planned", async () => {
    const state = panelState({});
    const { handlers, sendMessage } = build(state, () => ok(pathOut({ publish_state: "ready" })));
    await handlers.onPlanPath(2, 3);
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:planPath", trackId: 2, goalId: 3 });
    expect(state.coursePath?.courseId).toBe(COURSE_ID);
    expect(state.coursePath?.path?.publish_state).toBe("ready");
  });

  it("disables Save outline while the core is down, as the course screens do", () => {
    // Only serverUp of the connection props is read here; the rest of the props are not needed.
    const downLink = { serverUp: false } as unknown as PanelState["link"];
    const state = panelState({ link: downLink, coursePath: { courseId: COURSE_ID, path: pathOut({ accepted: false }) } });
    const { handlers } = build(state, () => ok());
    expect(buttonNamed(renderGoalsCourses(state, handlers).element, PATH_COPY.save).disabled).toBe(true);
  });

  it.each(["queued", "building"])("keeps Open on a path row with publish_state %s, and it opens the path", async (publishState) => {
    const state = panelState({ courses: await listedRows(publishState) });
    const { handlers, sendMessage } = build(state, () => ok(pathOut()));
    buttonNamed(renderGoalsCourses(state, handlers).element, COURSES_TAB_TEXT.openCourse).click();
    await settle();
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:path", courseId: COURSE_ID });
  });

  it("draws no Open button on a plain course row while it builds", () => {
    const state = panelState({ courses: [{ ...pathRow("running"), kind: undefined }] });
    const { handlers } = build(state, () => ok());
    expect(() => buttonNamed(renderGoalsCourses(state, handlers).element, COURSES_TAB_TEXT.openCourse)).toThrow();
  });
});

describe("path outline and edit state", () => {
  it("shows the outline while Edit outline is pressed on an accepted path, and Save outline brings the lessons back", async () => {
    const saved = pathOut({ accepted: true });
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: saved } });
    const { handlers, sendMessage } = build(state, () => ok(saved));
    handlers.onEditOutline();
    expect(renderGoalsCourses(state, handlers).element.querySelector(".path-outline")).not.toBeNull();
    await handlers.onSaveOutline({ lessons: [] });
    expect(sendMessage).toHaveBeenCalledWith({
      type: "panel:saveOutline",
      courseId: COURSE_ID,
      input: { lessons: [] },
    });
    expect(state.coursePath?.editing).toBe(false);
    expect(renderGoalsCourses(state, handlers).element.querySelector(".path-lessons")).not.toBeNull();
  });

  it("Start course clears the edit state and shows the lessons", async () => {
    const started = pathOut({ accepted: true });
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut(), editing: true } });
    const { handlers, sendMessage } = build(state, () => ok(started));
    await handlers.onStartPath();
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:startPath", courseId: COURSE_ID });
    expect(state.coursePath?.editing).toBe(false);
    expect(renderGoalsCourses(state, handlers).element.querySelector(".path-lessons")).not.toBeNull();
  });

  it("Cancel of the outline clears the edit state", () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut(), editing: true } });
    const { handlers } = build(state, () => ok());
    handlers.onCancelOutline();
    expect(state.coursePath?.editing).toBe(false);
  });

  it("a failed save rejects and keeps the outline open", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut(), editing: true } });
    const { handlers } = build(state, () => ({ ok: false, error: "refused" }));
    await expect(handlers.onSaveOutline({ lessons: [] })).rejects.toThrow("refused");
    expect(state.coursePath?.editing).toBe(true);
  });

  it("a failed start rejects and keeps the outline open", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID, path: pathOut(), editing: true } });
    const { handlers } = build(state, () => ({ ok: false, error: "refused" }));
    await expect(handlers.onStartPath()).rejects.toThrow("refused");
    expect(state.coursePath?.editing).toBe(true);
  });
});

describe("path reads while it builds", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the building path again each interval and stops once it is ready", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID } });
    const { handlers, sendMessage } = build(state, () => ok(pathOut({ publish_state: "queued" })));
    await handlers.onOpenPath(COURSE_ID);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    sendMessage.mockImplementation(async () => ok(pathOut({ publish_state: "ready" })));
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS * 3);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it("reads the path again while a lesson is generating and stops once it is ready", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID } });
    const { handlers, sendMessage } = build(state, () => ok(pathOut({ lessons: [lesson("generating")] })));
    await handlers.onOpenPath(COURSE_ID);
    sendMessage.mockImplementation(async () => ok(pathOut({ lessons: [lesson("ready")] })));
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS * 3);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it("keeps reading the open path when a lesson reply of the replaced path comes late", async () => {
    const state = panelState({});
    let release: (reply: PanelReply) => void = () => undefined;
    const { handlers, sendMessage } = build(state, (message) =>
      message.type === "panel:openLesson" ? new Promise<PanelReply>((resolve) => (release = resolve)) : ok(pathOut({ publish_state: "building" })),
    );
    await handlers.onOpenPath(COURSE_ID);
    const lessonOpen = handlers.onOpenLesson(11);
    await handlers.onOpenPath(8);
    release(ok(pathOut({ publish_state: "building" })));
    await lessonOpen;
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(sendMessage).toHaveBeenLastCalledWith({ type: "panel:path", courseId: 8 });
    expect(sendMessage).toHaveBeenCalledTimes(4);
    handlers.onClosePath();
  });

  it("stops reading when the path is closed", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID } });
    const { handlers, sendMessage } = build(state, () => ok(pathOut({ publish_state: "building" })));
    await handlers.onOpenPath(COURSE_ID);
    handlers.onClosePath();
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS * 3);
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("ends after the maximum wait, shows Check again, and reads no more until it is pressed", async () => {
    const state = panelState({ coursePath: { courseId: COURSE_ID } });
    const { handlers, sendMessage } = build(state, () => ok(pathOut({ publish_state: "building" })));
    await handlers.onOpenPath(COURSE_ID);
    await vi.advanceTimersByTimeAsync(COURSE_POLL_MAX_WAIT_MS + COURSE_POLL_INTERVAL_MS);
    expect(state.coursePath?.waitEnded).toBe(true);
    const reads = sendMessage.mock.calls.length;
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS * 3);
    expect(sendMessage.mock.calls.length).toBe(reads);
    const element = renderGoalsCourses(state, handlers).element;
    expect(element.textContent).toContain(COURSE_WAIT_COPY.line);
    buttonNamed(element, COURSE_WAIT_COPY.checkAgain).click();
    await vi.advanceTimersByTimeAsync(0);
    expect(sendMessage.mock.calls.length).toBe(reads + 1);
  });
});
