import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPublishBackend } from "../src/backgroundBackendPublish";
import type { CoursesApi } from "../src/coreClientCourses";
import type { CourseSummary } from "../src/coreClientTypes";
import type { ChromeLike, CourseLink, CourseState } from "../src/messages";
import { courseForConcepts } from "../src/sidepanelCourse";
import { renderCoursesTabParts } from "./helpers/coursesTabParts";
import { COURSE_STATE_TEXT, COURSE_WAIT_COPY, COURSES_TAB_TEXT } from "../src/ui/strings";
import type { PanelHandlers, Session } from "../src/types";
import { fakeCoreClient } from "./helpers/coreMocks";

const SESSION = {} as Session;

/** A core course in the given status; `overrides` sets the fields a case needs. */
function course(overrides: Partial<CourseSummary>): CourseSummary {
  return {
    id: 1,
    title: "Networks",
    version: 1,
    status: "ready",
    publish_state: "private",
    error: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    open_url: null,
    concept_ids: [3],
    ...overrides,
  };
}

/** A course as the panel holds it, with its build state. */
function link(overrides: Partial<CourseLink>): CourseLink {
  return { id: 1, title: "Networks", version: 1, state: "ready", concept_ids: [3], ...overrides };
}

/** The Courses list the panel gets for the core courses `items`. */
function backendOver(items: CourseSummary[]) {
  const courses = {
    listCoursesMeta: async () => ({ items, limit: 10, next_before_id: null, total: items.length }),
  } as unknown as CoursesApi;
  return createPublishBackend({
    api: {} as ChromeLike,
    requireSession: async () => SESSION,
    clientFor: () => fakeCoreClient({ courses }),
  });
}

describe("panel courses: state from the core", () => {
  it.each<[string, Partial<CourseSummary>, CourseState]>([
    ["a queued course", { status: "queued" }, "queued"],
    ["a generating course", { status: "generating" }, "running"],
    ["a building course", { status: "building" }, "running"],
    ["a course publish is queued for", { publish_state: "queued" }, "running"],
    ["a course publish is building", { publish_state: "building" }, "running"],
    ["a ready course", { status: "ready", publish_state: "private" }, "ready"],
    ["a course published", { status: "ready", publish_state: "published" }, "ready"],
    ["a failed course", { status: "failed" }, "failed"],
    ["a course whose publish failed", { publish_state: "failed" }, "failed"],
    ["a queued course whose publish failed", { status: "queued", publish_state: "failed" }, "failed"],
  ])("maps %s to %s", async (_label, fields, expected) => {
    const backend = backendOver([course(fields)]);
    const list = await backend.courses();
    expect(list.items[0]?.state).toBe(expected);
  });

  it("carries the core error text of a failed course", async () => {
    const backend = backendOver([course({ status: "failed", error: "model ran out of memory" })]);
    const list = await backend.courses();
    expect(list.items[0]).toMatchObject({ state: "failed", error: "model ran out of memory" });
  });

  it("lists courses of every status, not only the ready ones", async () => {
    const backend = backendOver([course({ id: 1, status: "queued" }), course({ id: 2, status: "ready" })]);
    const list = await backend.courses();
    expect(list.items.map((item) => item.id)).toEqual([1, 2]);
    expect(list.total).toBe(2);
  });
});

describe("courseForConcepts picks ready courses only", () => {
  it("skips a queued course that covers the concept and takes the ready one after it", () => {
    const courses = [link({ id: 1, state: "queued" }), link({ id: 2, state: "ready" })];
    expect(courseForConcepts(courses, [3])?.id).toBe(2);
  });

  it("returns undefined when only a building course covers the concept", () => {
    const courses = [link({ id: 1, state: "running" })];
    expect(courseForConcepts(courses, [3])).toBeUndefined();
  });
});

describe("Courses tab cards by state", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("shows each card's state, the error of a failed card, and an open button only on ready and failed cards", () => {
    const handlers = { onOpenCoursePreview: vi.fn() } as unknown as PanelHandlers;
    const courses = [
      link({ id: 1, title: "A", state: "queued" }),
      link({ id: 2, title: "B", state: "running" }),
      link({ id: 3, title: "C", state: "ready" }),
      link({ id: 4, title: "D", state: "failed", error: "model ran out of memory" }),
    ];
    root.append(renderCoursesTabParts(handlers, { courses, loadFailed: false, serverDown: false, onGenerate: vi.fn() }));

    const stateTexts = [...root.querySelectorAll("span.course-state")].map((node) => node.textContent);
    expect(stateTexts).toEqual([COURSE_STATE_TEXT.queued, COURSE_STATE_TEXT.running, COURSE_STATE_TEXT.ready, COURSE_STATE_TEXT.failed]);

    const cardHasOpen = [...root.querySelectorAll("li")].map((card) => card.querySelector("button") !== null);
    expect(cardHasOpen).toEqual([false, false, true, true]);
    expect(root.querySelector("li button")?.textContent).toBe(COURSES_TAB_TEXT.openCourse);

    const errorTexts = [...root.querySelectorAll("p.course-error")].map((node) => node.textContent);
    expect(errorTexts).toEqual(["model ran out of memory"]);
  });
});

describe("Courses tab wait line", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("shows the wait line and a Check again button while a course is queued after the wait ended", () => {
    const onCheckAgain = vi.fn();
    const courses = [link({ id: 1, title: "A", state: "queued" })];
    root.append(renderCoursesTabParts({} as PanelHandlers, { courses, loadFailed: false, serverDown: false, onGenerate: vi.fn(), courseWaitEnded: true, onCheckAgain }));

    expect(root.querySelector("p.course-wait-ended")?.textContent).toContain(COURSE_WAIT_COPY.line);
    const button = root.querySelector<HTMLButtonElement>("button.course-check-again");
    expect(button?.textContent).toBe(COURSE_WAIT_COPY.checkAgain);
    button?.click();
    expect(onCheckAgain).toHaveBeenCalledTimes(1);
  });

  it("shows no wait line when the wait ended but no course is in progress", () => {
    const courses = [link({ id: 1, title: "A", state: "ready" })];
    root.append(renderCoursesTabParts({} as PanelHandlers, { courses, loadFailed: false, serverDown: false, onGenerate: vi.fn(), courseWaitEnded: true }));

    expect(root.querySelector("p.course-wait-ended")).toBeNull();
  });

  it("shows no wait line when the flag is not set", () => {
    const courses = [link({ id: 1, title: "A", state: "running" })];
    root.append(renderCoursesTabParts({} as PanelHandlers, { courses, loadFailed: false, serverDown: false, onGenerate: vi.fn() }));

    expect(root.querySelector("p.course-wait-ended")).toBeNull();
  });
});
