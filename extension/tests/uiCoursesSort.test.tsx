// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PanelHandlers } from "../src/sidepanel";
import { renderCoursesTabParts } from "./helpers/coursesTabParts";
import type { SortOrder } from "../src/ui/sortControl";
import { sortRowsByTopic } from "../src/ui/panel/sortRows";

const two = [
  { id: 7, title: "Linear algebra", version: 2 },
  { id: 8, title: "Zoology", version: 1 },
];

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

function titles(root: HTMLElement): (string | null)[] {
  return [...root.querySelectorAll(".course-card > span:first-child")].map((node) => node.textContent);
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("courses tab sort control", () => {
  it("draws one shared sort control with its two native selects", () => {
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesTabParts(handlers(), { courses: two, loadFailed: false, serverDown: false, onGenerate: vi.fn() }));
    expect(root.querySelectorAll(".sort-control")).toHaveLength(1);
    expect(root.querySelectorAll(".sort-control select")).toHaveLength(2);
  });

  it("choosing Z to A in the direction select calls onSort with name and inverse, and the redraw lists the courses Z to A", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const onSort = vi.fn((_sort: string, order: SortOrder) => {
      root.replaceChildren(renderCoursesTabParts(handlers(), { courses: two, loadFailed: false, serverDown: false, onGenerate: vi.fn(), order, onSort }));
    });
    root.append(renderCoursesTabParts(handlers(), { courses: two, loadFailed: false, serverDown: false, onGenerate: vi.fn(), onSort }));
    expect(titles(root)).toEqual(["Linear algebra", "Zoology"]);
    const order = root.querySelector<HTMLSelectElement>(".sort-order");
    if (order === null) throw new Error("order select not drawn");
    order.value = "inverse";
    order.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onSort).toHaveBeenCalledWith("name", "inverse");
    expect(titles(root)).toEqual(["Zoology", "Linear algebra"]);
  });

  it("sorts rows by the topic key, direct then inverse", () => {
    const rows = [
      { topic: "Zoology" },
      { topic: "Algebra" },
      { topic: undefined },
      {},
    ];
    expect(sortRowsByTopic(rows, "direct").map((row) => row.topic)).toEqual([
      "Algebra",
      "Zoology",
      undefined,
      undefined,
    ]);
    expect(sortRowsByTopic(rows, "inverse").map((row) => row.topic)).toEqual([
      undefined,
      undefined,
      "Zoology",
      "Algebra",
    ]);
  });
});
