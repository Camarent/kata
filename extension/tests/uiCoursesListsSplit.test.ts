// @ts-nocheck
import { describe, expect, it, vi } from "vitest";
import { renderGoalsCourses, renderLibraryLists } from "../src/sidepanelCoursesView";
import { renderCoursesAndLists } from "./helpers/coursesTabParts";
import type { PanelHandlers } from "../src/types";
import type { PanelState } from "../src/sidepanelState";

const READY_COURSE = {
  id: 7,
  title: "Linear algebra",
  version: 2,
  state: "ready",
  error: null,
  created_at: "2026-11-01T10:00:00Z",
};

const LIST = { id: 3, name: "Reading", item_count: 1 };

function handlers(): PanelHandlers {
  return {
    onOpenGenerate: vi.fn(),
    onNewList: vi.fn(),
    onOpenList: vi.fn(),
    onOpenCoursePreview: vi.fn(async () => {}),
  };
}

/** A tab with one course and one list, no sub-screen open. */
function plainState(): PanelState {
  return { courses: [READY_COURSE], lists: [LIST] };
}

/** Button with the given visible text inside root; fails the test when there is none. */
function hasButton(root: HTMLElement, text: string): boolean {
  return [...root.querySelectorAll("button")].some((b) => b.textContent === text);
}

describe("courses and lists split: each part alone", () => {
  it("renderGoalsCourses alone draws the courses section with Generate course and no lists", () => {
    const part = renderGoalsCourses(plainState(), handlers());
    expect(part.subScreenOpen).toBe(false);
    expect(part.element.querySelector(".course-list li")).not.toBeNull();
    expect(part.element.querySelector(".lists-section")).toBeNull();
    expect(hasButton(part.element, "Reading")).toBe(false);
  });

  it("renderGoalsCourses alone has no New list button", () => {
    const part = renderGoalsCourses(plainState(), handlers());
    expect(part.element.querySelectorAll(".row button")).toHaveLength(1);
  });

  it("renderLibraryLists alone draws the lists section with New list and no course rows", () => {
    const part = renderLibraryLists(plainState(), handlers());
    expect(part.subScreenOpen).toBe(false);
    expect(part.element.querySelector(".lists-section")).not.toBeNull();
    expect(part.element.querySelector(".list-card")).not.toBeNull();
    expect(part.element.querySelector(".course-list")).toBeNull();
    expect(hasButton(part.element, "New list")).toBe(true);
    expect(hasButton(part.element, "Linear algebra")).toBe(false);
  });
});

describe("courses and lists split: sub-screens", () => {
  it("a plain state reports no sub-screen open for either part", () => {
    expect(renderGoalsCourses(plainState(), handlers()).subScreenOpen).toBe(false);
    expect(renderLibraryLists(plainState(), handlers()).subScreenOpen).toBe(false);
  });

  it.each([
    ["course page", { coursePage: { title: "Linear algebra", version: 2, concepts: [] } }],
    ["course preview", { coursePreview: { courseId: 7, title: "Linear algebra", version: 2, concepts: [] } }],
    [
      "course regenerate",
      {
        courseRegenerate: { courseId: 7 },
        coursePreview: { courseId: 7, title: "Linear algebra", version: 2, concepts: [] },
      },
    ],
    ["course generate", { courseGenerate: true }],
  ])("Goals reports the %s sub-screen open and draws it alone as the courses view does", (_name, extra) => {
    const state = { ...plainState(), ...extra };
    const part = renderGoalsCourses(state, handlers());
    expect(part.subScreenOpen).toBe(true);
    expect(part.element.outerHTML).toBe(renderCoursesAndLists(state, handlers()).outerHTML);
    expect(part.element.querySelector(".lists-section")).toBeNull();
  });

  it.each([
    ["list create", { listCreate: { name: "", error: null } }],
    ["list detail", { listScreen: { name: "Reading", items: [] } }],
    ["list rename", { listScreen: { name: "Reading", items: [], rename: { name: "Reading", error: null } } }],
    ["list delete", { listScreen: { name: "Reading", items: [], deleteOpen: true } }],
  ])("Library reports the %s sub-screen open and draws it alone as the courses view does", (_name, extra) => {
    const state = { ...plainState(), ...extra };
    const part = renderLibraryLists(state, handlers());
    expect(part.subScreenOpen).toBe(true);
    expect(part.element.outerHTML).toBe(renderCoursesAndLists(state, handlers()).outerHTML);
    expect(part.element.querySelector(".course-list")).toBeNull();
  });

  it("a course sub-screen open wins over a list sub-screen: Goals is the one drawn", () => {
    const state = { ...plainState(), courseGenerate: true, listCreate: { name: "", error: null } };
    expect(renderGoalsCourses(state, handlers()).subScreenOpen).toBe(true);
    expect(renderCoursesAndLists(state, handlers()).outerHTML).toBe(
      renderGoalsCourses(state, handlers()).element.outerHTML,
    );
  });
});
