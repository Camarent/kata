// @ts-nocheck -- reason: the handler stub lists only the generate action, as uiCourses.test.ts does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderCourseGenerate } from "../src/ui/panel/courseGenerate";
import type { NamedList } from "../src/coreClientTypes";

const lists: NamedList[] = [
  { id: 5, name: "Week 1", created_at: "2026-11-01T10:00:00Z" },
  { id: 9, name: "Week 2", created_at: "2026-11-02T10:00:00Z" },
];

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  root.remove();
});

/** Lets the submit promise settle: the handler and the state update run in a few microtasks. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

/** Mounts the generate screen with the lists; returns the create handler spy. */
function mountGenerate(): ReturnType<typeof vi.fn> {
  const onCreateCourse = vi.fn(async () => {});
  const handlers = { onCreateCourse };
  root.append(
    renderCourseGenerate(handlers, {
      serverDown: false,
      lists,
      onCancel: vi.fn(),
      onDone: vi.fn(),
    }),
  );
  return onCreateCourse;
}

/** Types the title and submits the form. */
function submitWithTitle(title: string): void {
  const input = root.querySelector<HTMLInputElement>("input[name=title]");
  if (input === null) throw new Error("no title input");
  input.value = title;
  root
    .querySelector("form")
    ?.dispatchEvent(new Event("submit", { cancelable: true }));
}

describe("course generate List select", () => {
  it("offers No list first and one option per user list", () => {
    mountGenerate();
    const options = [
      ...root.querySelectorAll<HTMLOptionElement>("select[name=list] option"),
    ];
    expect(options.map((o) => o.value)).toEqual(["", "5", "9"]);
    expect(options.map((o) => o.textContent)).toEqual([
      "No list",
      "Week 1",
      "Week 2",
    ]);
  });

  it("a chosen list id reaches the generate call", async () => {
    const onCreateCourse = mountGenerate();
    const select = root.querySelector<HTMLSelectElement>("select[name=list]");
    if (select === null) throw new Error("no list select");
    select.value = "9";
    submitWithTitle("Algebra");
    await settle();
    expect(onCreateCourse).toHaveBeenCalledOnce();
    expect(onCreateCourse).toHaveBeenCalledWith("Algebra", 9);
  });

  it("No list sends the title alone", async () => {
    const onCreateCourse = mountGenerate();
    submitWithTitle("Algebra");
    await settle();
    expect(onCreateCourse).toHaveBeenCalledWith("Algebra");
  });
});
