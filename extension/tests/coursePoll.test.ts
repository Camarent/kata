import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COURSE_POLL_INTERVAL_MS, COURSE_POLL_MAX_WAIT_MS } from "../src/config";
import type { CourseConcept } from "../src/coreClientCourses";
import { coursePoll } from "../src/coursePoll";
import type { CourseLink, PanelMessage, PanelReply } from "../src/messages";
import { courseHandlers, loadPanelCourses } from "../src/sidepanelCourse";
import type { PanelState } from "../src/sidepanelState";

const queued: CourseLink = { id: 1, title: "Algebra", version: 1, state: "queued", concept_ids: [3] };
const ready: CourseLink = { ...queued, state: "ready" };
const concept: CourseConcept = { id: 3, label: "Groups", state: "new", mastery: 0 };

/** A panel state with no session and the given courses or preview; the other fields are the first-run values. */
function panelState(overrides: Partial<PanelState>): PanelState {
  return { session: null, status: { kind: "idle" }, ...overrides };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("coursePoll", () => {
  it("reloads a queued course and shows it ready with no click", async () => {
    const state = panelState({ courses: [queued] });
    const reload = vi.fn(async () => {
      state.courses = [ready];
    });
    const draw = vi.fn();
    const poll = coursePoll({ state, reload, draw });
    poll.start();
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(state.courses?.[0]?.state).toBe("ready");
    poll.stop();
  });

  it("keeps reloading while a course runs and ends its timer once none is in progress", async () => {
    const running: CourseLink = { ...queued, state: "running" };
    const state = panelState({ courses: [running] });
    const reload = vi.fn(async () => {
      state.courses = reload.mock.calls.length === 1 ? [running] : [ready];
    });
    const poll = coursePoll({ state, reload, draw: vi.fn() });
    poll.start();
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends its timer after COURSE_POLL_MAX_WAIT_MS with a course still queued and sets courseWaitEnded", async () => {
    const state = panelState({ courses: [queued] });
    const reload = vi.fn(async () => {});
    const draw = vi.fn();
    const poll = coursePoll({ state, reload, draw });
    poll.start();
    await vi.advanceTimersByTimeAsync(COURSE_POLL_MAX_WAIT_MS);
    expect(vi.getTimerCount()).toBe(0);
    expect(state.courseWaitEnded).toBe(true);
    expect(draw).toHaveBeenLastCalledWith();
    const reloadsAtLimit = reload.mock.calls.length;
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(reload.mock.calls.length).toBe(reloadsAtLimit);
  });

  it("clears courseWaitEnded when the course finishes during the poll", async () => {
    const running: CourseLink = { ...queued, state: "running" };
    const state = panelState({ courses: [running], courseWaitEnded: true });
    const reload = vi.fn(async () => {
      state.courses = [ready];
    });
    const poll = coursePoll({ state, reload, draw: vi.fn() });
    poll.start();
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(state.courseWaitEnded).toBe(false);
  });

  it("a poll that ends because every course finished never sets courseWaitEnded", async () => {
    const running: CourseLink = { ...queued, state: "running" };
    const state = panelState({ courses: [running] });
    const reload = vi.fn(async () => {
      state.courses = [ready];
    });
    const draw = vi.fn();
    const poll = coursePoll({ state, reload, draw });
    poll.start();
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(vi.getTimerCount()).toBe(0);
    expect(state.courseWaitEnded).not.toBe(true);
  });

  it("starts no timer when no listed course is in progress", () => {
    const state = panelState({ courses: [ready] });
    const poll = coursePoll({ state, reload: vi.fn(async () => {}), draw: vi.fn() });
    poll.start();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stop ends the timer, as on pagehide, so no reload runs afterwards", async () => {
    const state = panelState({ courses: [queued] });
    const reload = vi.fn(async () => {});
    const poll = coursePoll({ state, reload, draw: vi.fn() });
    poll.start();
    expect(vi.getTimerCount()).toBe(1);
    poll.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(reload).not.toHaveBeenCalled();
  });

  it("a create of a queued course starts the poll", async () => {
    const state = panelState({ courses: [] });
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> => {
      if (message.type === "panel:courses") return { ok: true, data: { items: [queued], limit: 5, total: 1 } };
      return { ok: true };
    });
    const api = { runtime: { sendMessage } };
    const poll = coursePoll({ state, reload: () => loadPanelCourses(api, state), draw: vi.fn() });
    const { onCreateCourse } = courseHandlers({ api, state, draw: vi.fn(), startCoursePoll: () => poll.start() });
    await onCreateCourse("Algebra");
    expect(vi.getTimerCount()).toBe(1);
    poll.stop();
  });

  it("a refused reload keeps the listed course, shows the load error and keeps the timer running", async () => {
    const state = panelState({ courses: [queued] });
    const sendMessage = vi.fn(async (): Promise<PanelReply> => ({ ok: false, error: "background did not answer" }));
    const api = { runtime: { sendMessage } };
    const draw = vi.fn();
    const poll = coursePoll({ state, reload: () => loadPanelCourses(api, state), draw });
    poll.start();
    await vi.advanceTimersByTimeAsync(COURSE_POLL_INTERVAL_MS);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(state.courses).toEqual([queued]);
    expect(state.coursesFailed).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
    poll.stop();
  });

  it("Check again clears courseWaitEnded, reloads the list and restarts the poll while a course is in progress", async () => {
    const state = panelState({ courses: [queued], courseWaitEnded: true });
    const sendMessage = vi.fn(async (): Promise<PanelReply> => ({ ok: true, data: { items: [queued], limit: 5, total: 1 } }));
    const api = { runtime: { sendMessage } };
    const poll = coursePoll({ state, reload: () => loadPanelCourses(api, state), draw: vi.fn() });
    const { onCheckCourseAgain } = courseHandlers({ api, state, draw: vi.fn(), startCoursePoll: () => poll.start() });
    await onCheckCourseAgain?.();
    expect(state.courseWaitEnded).toBe(false);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
    poll.stop();
  });

  it("a regenerate moves an open preview to the new version and its concepts", async () => {
    const state = panelState({
      courses: [ready],
      coursePreview: { courseId: 1, title: "Algebra", version: 1 },
    });
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> => {
      if (message.type === "panel:courses") {
        return { ok: true, data: { items: [{ ...ready, version: 2 }], limit: 5, total: 1 } };
      }
      if (message.type === "panel:courseConcepts") return { ok: true, data: [concept] };
      return { ok: true };
    });
    const { onRegenerateCourse } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await onRegenerateCourse(1);
    expect(state.coursePreview?.version).toBe(2);
    expect(state.coursePreview?.concepts).toEqual([concept]);
  });
});
