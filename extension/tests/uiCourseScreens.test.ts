// @ts-nocheck
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelHandlers } from "../src/sidepanel";
import { renderCourseDetail } from "../src/ui/panel/courseDetail";
import { renderCourseGenerate } from "../src/ui/panel/courseGenerate";
import { COURSE_CSS } from "../src/ui/panel/courseCss";
import type { CourseSummary } from "../src/coreClient";
import { TEXT_COURSE_GENERATE } from "../src/ui/strings";

const ADD_EXAM = TEXT_COURSE_GENERATE[4];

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

function handlers(): PanelHandlers {
  return {
    onSignIn: vi.fn(),
    onDisconnect: vi.fn(),
    onChangeServer: vi.fn(),
    onCancelChange: vi.fn(),
    onKnown: vi.fn(async () => "saved" as const),
    onScan: vi.fn(async () => {}),
    onReview: vi.fn(async () => {}),
    onSetConcept: vi.fn(async () => {}),
    onCloseReview: vi.fn(),
    onOpenCourse: vi.fn(async () => {}),
    onOpenCoursePreview: vi.fn(async () => {}),
    onCloseCoursePreview: vi.fn(),
    onOpenCourseRegenerate: vi.fn(),
    onCloseCourseRegenerate: vi.fn(),
    onDeleteCourse: vi.fn(async () => {}),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
  };
}

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  root.remove();
});

describe("course-generate form", () => {
  it("wraps the Add an exam checkbox in a label that carries its text", () => {
    root.append(renderCourseGenerate(handlers(), { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    const checkbox = root.querySelector<HTMLInputElement>("input[type=checkbox]");
    expect(checkbox).not.toBeNull();
    const label = checkbox?.closest("label");
    expect(label?.textContent).toContain(ADD_EXAM);
  });

  it("keeps the exam checkbox disabled, since the create request has no exam field", () => {
    root.append(renderCourseGenerate(handlers(), { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    expect(root.querySelector<HTMLInputElement>("input[type=checkbox]")?.disabled).toBe(true);
  });

  it("draws no text input without a label ancestor or an aria-label", () => {
    root.append(renderCourseGenerate(handlers(), { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    const bare = [...root.querySelectorAll<HTMLInputElement>("input[type=text]")].filter(
      (input) => input.closest("label") === null && !input.hasAttribute("aria-label"),
    );
    expect(bare).toHaveLength(0);
  });
});

describe("course-detail actions", () => {
  it("puts the five action buttons, Remove included, in one course-actions container", () => {
    root.append(
      renderCourseDetail(handlers(), {
        course,
        concepts: [],
        loadFailed: false,
        onBack: vi.fn(),
        onRegenerate: vi.fn(),
      }),
    );
    const row = root.querySelector(".course-actions");
    expect(row?.querySelectorAll("button")).toHaveLength(5);
  });
});

describe("course screen styles", () => {
  it("gives the action row flex-wrap", () => {
    expect(COURSE_CSS).toMatch(/\.course-actions\s*\{[^}]*flex-wrap:\s*wrap/);
  });

  it("uses tokens only, no hex colour", () => {
    expect(COURSE_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
