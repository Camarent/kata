// @ts-nocheck -- reason: the handler stub lists only the course actions, as uiCourseScreens.test.ts does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderCourseDetail } from "../src/ui/panel/courseDetail";
import type { CourseSummary } from "../src/coreClient";
import { COURSE_DETAIL_TEXT } from "../src/ui/strings";
import { courseHandlers } from "../src/sidepanelCourse";
import type { PanelState } from "../src/sidepanelState";

const course: CourseSummary = {
  id: 7,
  title: "Linear algebra",
  status: "ready",
  concept_ids: [1, 2],
  version: 2,
  error: null,
  publish_state: "ready",
  open_url: "https://learn.invalid/courses/7",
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

/** Lets the confirm promise settle: askConfirm resolves in a few microtasks. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

/** Mounts the course preview with a delete handler; returns the delete handler spy. */
function mountPreview(
  onDeleteCourse = vi.fn(async () => {}),
): ReturnType<typeof vi.fn> {
  const handlers = { onDeleteCourse, onOpenCourse: vi.fn(async () => {}) };
  root.append(
    renderCourseDetail(handlers, {
      course,
      concepts: [],
      loadFailed: false,
      onBack: vi.fn(),
      onRegenerate: vi.fn(),
    }),
  );
  return onDeleteCourse;
}

/** The Remove course button inside root, or throws. */
function removeButton(): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === COURSE_DETAIL_TEXT.remove,
  );
  if (!found) throw new Error(`no button "${COURSE_DETAIL_TEXT.remove}"`);
  return found;
}

describe("course preview Remove", () => {
  it("confirmed removal calls onDeleteCourse once with the course id", async () => {
    const onDeleteCourse = mountPreview();
    removeButton().click();
    expect(root.querySelector(".confirm-message")?.textContent).toBe(
      COURSE_DETAIL_TEXT.removeQuestion,
    );
    (root.querySelector(".confirm-yes") as HTMLButtonElement).click();
    await settle();
    expect(onDeleteCourse).toHaveBeenCalledOnce();
    expect(onDeleteCourse).toHaveBeenCalledWith(7);
  });

  it("cancel in the confirm removes nothing", async () => {
    const onDeleteCourse = mountPreview();
    removeButton().click();
    (root.querySelector(".confirm-no") as HTMLButtonElement).click();
    await settle();
    expect(root.querySelector(".confirm")).toBeNull();
    expect(onDeleteCourse).not.toHaveBeenCalled();
  });

  it("a rejected removal shows the remove-failed line and keeps the preview", async () => {
    const onDeleteCourse = vi.fn(async () => {
      throw new Error("core down");
    });
    mountPreview(onDeleteCourse);
    removeButton().click();
    (root.querySelector(".confirm-yes") as HTMLButtonElement).click();
    await settle();
    expect(onDeleteCourse).toHaveBeenCalledOnce();
    expect(root.querySelector("p.error")?.textContent).toBe(
      COURSE_DETAIL_TEXT.removeFailed,
    );
    expect(root.querySelector("section.course-detail")).not.toBeNull();
  });

  it("a confirmed removal clears the preview of the deleted course", async () => {
    const sendMessage = vi.fn(async () => ({ ok: true }));
    const state: PanelState = {
      courses: [],
      coursePreview: {
        courseId: 7,
        title: course.title,
        version: course.version,
      },
    };
    const draw = vi.fn();
    const { onDeleteCourse } = courseHandlers({
      api: { runtime: { sendMessage } },
      state,
      draw,
    });
    await onDeleteCourse(7);
    expect(state.coursePreview).toBeNull();
    expect(draw).toHaveBeenCalled();
  });
});
