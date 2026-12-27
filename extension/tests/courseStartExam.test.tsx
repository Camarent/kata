// @ts-nocheck -- reason: the handler stub lists only the course actions, as uiCourseRemove.test.tsx does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderCourseDetail } from "../src/ui/panel/courseDetail";
import type { CourseSummary } from "../src/coreClient";
import { COURSE_ACTION_TEXT } from "../src/ui/courseStrings";
import { COURSE_DETAIL_TEXT, COURSES_TAB_TEXT } from "../src/ui/strings";
import { userMessage } from "../src/ui/userMessage";
import { drawInScope, syncChildren } from "../src/ui/jsx/keptHosts";

const course: CourseSummary = {
  id: 7,
  title: "Linear algebra",
  status: "ready",
  concept_ids: [1, 2],
  version: 2,
  error: null,
  publish_state: "ready",
  open_url: null,
  created_at: "2026-11-01T10:00:00Z",
  updated_at: "2026-11-02T10:00:00Z",
};

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  root.remove();
});

/** Lets the click handler's promise settle and Preact redraw. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Mounts the course preview with the given open handler. */
function mountPreview(onOpenCourse: () => Promise<void>): void {
  const handlers = { onDeleteCourse: vi.fn(async () => {}), onOpenCourse };
  root.append(
    renderCourseDetail(handlers, {
      course,
      concepts: [],
      loadFailed: false,
      onBack: vi.fn(),
      onRegenerate: vi.fn(),
    }),
  );
}

/** The button with the given label inside root, or throws. */
function button(label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === label,
  );
  if (!found) throw new Error(`no button "${label}"`);
  return found;
}

/** The action error line under the buttons, or null. */
function actionError(): string | null {
  return root.querySelector("p.error")?.textContent ?? null;
}

describe("course preview Open course page and Start exam", () => {
  it("a rejected open shows the not-ready message for a course without an open link", async () => {
    const onOpenCourse = vi.fn(async () => {
      throw new Error(COURSES_TAB_TEXT.notPublished);
    });
    mountPreview(onOpenCourse);
    button(COURSE_DETAIL_TEXT.startExam).click();
    await settle();
    expect(onOpenCourse).toHaveBeenCalledWith(7);
    expect(actionError()).toBe(COURSE_ACTION_TEXT.notReady);
  });

  it("another rejected open shows the userMessage text of the error", async () => {
    const failure = new Error("course is not ready");
    mountPreview(async () => {
      throw failure;
    });
    button(COURSE_DETAIL_TEXT.openPage).click();
    await settle();
    expect(actionError()).toBe(userMessage(failure));
  });

  it("a second press clears the old message", async () => {
    let reject = true;
    mountPreview(async () => {
      if (reject) throw new Error(COURSES_TAB_TEXT.notPublished);
    });
    button(COURSE_DETAIL_TEXT.startExam).click();
    await settle();
    expect(actionError()).toBe(COURSE_ACTION_TEXT.notReady);
    reject = false;
    button(COURSE_DETAIL_TEXT.startExam).click();
    await settle();
    expect(actionError()).toBeNull();
  });

  it("a poll redraw keeps the not-ready message of a refused Start exam", async () => {
    const onOpenCourse = vi.fn(async () => {
      throw new Error(COURSES_TAB_TEXT.notPublished);
    });
    const handlers = { onDeleteCourse: vi.fn(async () => {}), onOpenCourse };
    const props = { course, concepts: [], loadFailed: false, onBack: vi.fn(), onRegenerate: vi.fn() };
    // Same draw scope as the panel's redraw: the course detail host is kept between draws.
    const draw = (): void => drawInScope(root, "course-detail", () => syncChildren(root, [renderCourseDetail(handlers, props)]));
    draw();
    button(COURSE_DETAIL_TEXT.startExam).click();
    await settle();
    expect(actionError()).toBe(COURSE_ACTION_TEXT.notReady);
    draw();
    expect(actionError()).toBe(COURSE_ACTION_TEXT.notReady);
  });

  it("a resolving open shows no message", async () => {
    const onOpenCourse = vi.fn(async () => {});
    mountPreview(onOpenCourse);
    button(COURSE_DETAIL_TEXT.openPage).click();
    await settle();
    expect(onOpenCourse).toHaveBeenCalledWith(7);
    expect(actionError()).toBeNull();
  });
});
