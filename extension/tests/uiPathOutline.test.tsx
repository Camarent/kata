import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPathOutline, type PathOutlineHandlers } from "../src/ui/panel/pathOutline";
import type { OutlineIn, PathOut } from "../src/coreClientPath";
import { CoreHttpError } from "../src/coreClientErrors";
import { PATH_COPY } from "../src/ui/panel/pathCopy";
import { userMessage } from "../src/ui/userMessage";

type Lesson = PathOut["lessons"][number];

function lesson(id: number, title: string): Lesson {
  return { check: [], concepts: [{ id: id * 10, label: `Concept ${id}`, state: "new" }], error: null, id, status: "outline", title };
}

function makePath(over: Partial<PathOut> = {}): PathOut {
  return {
    accepted: false,
    course_id: 7,
    goal_id: null,
    lessons: [lesson(1, "Intro"), lesson(2, "Loops"), lesson(3, "Sums")],
    next_lesson_id: null,
    open_url: null,
    publish_state: "draft",
    title: "Algebra",
    ...over,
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

/** How many microtask turns a test waits for the handler promises and the state updates to settle. */
const SETTLE_TURNS = 10;

/** Lets the handler promises and the state updates settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < SETTLE_TURNS; i++) await Promise.resolve();
}

/** Handler spies: each records its calls and resolves at once. */
function handlersStub() {
  return {
    onSave: vi.fn(async (_outline: OutlineIn) => {}),
    onStart: vi.fn(async () => {}),
    onCancelOutline: vi.fn(() => {}),
  } satisfies PathOutlineHandlers;
}

function mount(path: PathOut = makePath(), serverDown = false, handlers = handlersStub()): ReturnType<typeof handlersStub> {
  root.append(renderPathOutline({ path, serverDown }, handlers));
  return handlers;
}

function titleInputs(): HTMLInputElement[] {
  return [...root.querySelectorAll<HTMLInputElement>("input[type=text]")];
}

function buttonNamed(label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.getAttribute("aria-label")?.startsWith(label));
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
}

function buttonText(text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent.trim() === text);
  if (found === undefined) throw new Error(`no button ${text}`);
  return found;
}

function typeTitle(index: number, value: string): void {
  const input = titleInputs()[index];
  if (input === undefined) throw new Error("no title input");
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("course outline rows", () => {
  it("draws a row per lesson with a labelled title field and its concept names", () => {
    mount();
    const rows = root.querySelectorAll("li.path-lesson-row");
    expect(rows.length).toBe(3);
    expect(titleInputs().map((input) => input.value)).toEqual(["Intro", "Loops", "Sums"]);
    expect(root.querySelector("label.path-lesson-title")?.textContent).toContain(PATH_COPY.titleLabel);
    expect(rows[1]?.textContent).toContain("Concept 2");
  });

  it("keeps the focus and the typed text over a redraw", async () => {
    mount();
    const input = titleInputs()[0];
    if (input === undefined) throw new Error("no title input");
    input.focus();
    typeTitle(0, "Intro to algebra");
    await settle();
    expect(titleInputs()[0]).toBe(input);
    expect(input.value).toBe("Intro to algebra");
    expect(document.activeElement).toBe(input);
  });
});

describe("course outline reorder and remove", () => {
  it("names each move and remove button by its lesson title", () => {
    mount();
    expect(buttonNamed(PATH_COPY.moveDown).getAttribute("aria-label")).toContain("Intro");
    expect(buttonNamed(`${PATH_COPY.moveUp}: Loops`).getAttribute("aria-label")).toContain("Loops");
    expect(buttonNamed(`${PATH_COPY.remove}: Sums`).getAttribute("aria-label")).toContain("Sums");
  });

  it("the first row cannot move up and the last cannot move down", () => {
    mount();
    expect(buttonNamed(`${PATH_COPY.moveUp}: Intro`).disabled).toBe(true);
    expect(buttonNamed(`${PATH_COPY.moveDown}: Sums`).disabled).toBe(true);
    expect(buttonNamed(`${PATH_COPY.moveDown}: Intro`).disabled).toBe(false);
  });

  it("the only row cannot be removed", () => {
    mount(makePath({ lessons: [lesson(1, "Intro")] }));
    expect(buttonNamed(PATH_COPY.remove).disabled).toBe(true);
  });

  it.each(["generating", "ready", "done"])("Remove is off for a %s lesson, the core refuses to remove it", (status) => {
    mount(makePath({ lessons: [{ ...lesson(1, "Intro"), status }, lesson(2, "Loops")] }));
    expect(buttonNamed(`${PATH_COPY.remove}: Intro`).disabled).toBe(true);
    expect(buttonNamed(`${PATH_COPY.remove}: Loops`).disabled).toBe(false);
  });

  it.each(["outline", "planned", "failed"])("Remove is on for a %s lesson", (status) => {
    mount(makePath({ lessons: [{ ...lesson(1, "Intro"), status }, lesson(2, "Loops")] }));
    expect(buttonNamed(`${PATH_COPY.remove}: Intro`).disabled).toBe(false);
  });

  it("a removed row leaves a note that Cancel restores it, on an accepted path", async () => {
    mount(makePath({ accepted: true }));
    buttonNamed(`${PATH_COPY.remove}: Sums`).click();
    await settle();
    expect([...root.querySelectorAll(".path-outline-note")].map((p) => p.textContent)).toContain(PATH_COPY.removedNote);
    expect(PATH_COPY.removedNote).toContain("Cancel restores it");
  });

  it("Move down swaps the row with the next one", async () => {
    const handlers = mount();
    buttonNamed(`${PATH_COPY.moveDown}: Intro`).click();
    await settle();
    expect(titleInputs().map((input) => input.value)).toEqual(["Loops", "Intro", "Sums"]);
    buttonText(PATH_COPY.save).click();
    await settle();
    expect(handlers.onSave.mock.calls[0]?.[0].lessons.map((lessonIn) => lessonIn.id)).toEqual([2, 1, 3]);
  });
});

describe("course outline save and start", () => {
  it("Save outline calls onSave once with id, title and concept ids in shown order", async () => {
    const handlers = mount();
    buttonNamed(`${PATH_COPY.moveDown}: Intro`).click();
    await settle();
    buttonText(PATH_COPY.save).click();
    await settle();
    expect(handlers.onSave).toHaveBeenCalledOnce();
    expect(handlers.onSave).toHaveBeenCalledWith({
      lessons: [
        { id: 2, title: "Loops", concept_ids: [20] },
        { id: 1, title: "Intro", concept_ids: [10] },
        { id: 3, title: "Sums", concept_ids: [30] },
      ],
    });
  });

  it("Start course saves the changed rows first, then starts", async () => {
    const calls: string[] = [];
    const handlers = handlersStub();
    handlers.onSave.mockImplementation(async () => {
      calls.push("save");
    });
    handlers.onStart.mockImplementation(async () => {
      calls.push("start");
    });
    mount(makePath(), false, handlers);
    typeTitle(0, "Renamed");
    await settle();
    buttonText(PATH_COPY.start).click();
    await settle();
    expect(calls).toEqual(["save", "start"]);
    expect(handlers.onSave.mock.calls[0]?.[0].lessons[0].title).toBe("Renamed");
  });

  it("Start course with no change starts without saving", async () => {
    const handlers = mount();
    buttonText(PATH_COPY.start).click();
    await settle();
    expect(handlers.onSave).not.toHaveBeenCalled();
    expect(handlers.onStart).toHaveBeenCalledOnce();
  });

  it("a failed save does not start the course", async () => {
    const handlers = handlersStub();
    handlers.onSave.mockRejectedValue(Object.assign(new Error("slow"), { name: "TimeoutError" }));
    mount(makePath(), false, handlers);
    typeTitle(0, "Renamed");
    await settle();
    buttonText(PATH_COPY.start).click();
    await settle();
    expect(handlers.onStart).not.toHaveBeenCalled();
    expect(root.querySelector("[role=alert]")?.textContent).toBe(userMessage(Object.assign(new Error("slow"), { name: "TimeoutError" })));
  });
});

describe("course outline failures and busy state", () => {
  it("a failed call shows userMessage in role alert and keeps the typed rows", async () => {
    const handlers = handlersStub();
    const err = new CoreHttpError(409, "no_sources");
    handlers.onSave.mockRejectedValue(err);
    mount(makePath(), false, handlers);
    typeTitle(1, "Typed loops");
    buttonText(PATH_COPY.save).click();
    await settle();
    expect(root.querySelector("[role=alert]")?.textContent).toBe(userMessage(err));
    expect(titleInputs()[1]?.value).toBe("Typed loops");
  });

  it("a Save refused with 409 lesson_started shows its refusal copy in role alert", async () => {
    const handlers = handlersStub();
    handlers.onSave.mockRejectedValue(new CoreHttpError(409, "lesson_started"));
    mount(makePath(), false, handlers);
    buttonText(PATH_COPY.save).click();
    await settle();
    expect(root.querySelector("[role=alert]")?.textContent).toBe(PATH_COPY.refusals.lesson_started);
  });

  it("a Save refused with 422 concept_not_in_goal shows its refusal copy in role alert", async () => {
    const handlers = handlersStub();
    handlers.onSave.mockRejectedValue(new CoreHttpError(422, "concept_not_in_goal"));
    mount(makePath(), false, handlers);
    buttonText(PATH_COPY.save).click();
    await settle();
    expect(root.querySelector("[role=alert]")?.textContent).toBe(PATH_COPY.refusals.concept_not_in_goal);
  });

  it("while a call runs every button is off", async () => {
    const handlers = handlersStub();
    handlers.onSave.mockReturnValue(new Promise<void>(() => {}));
    mount(makePath({ accepted: true }), false, handlers);
    buttonText(PATH_COPY.save).click();
    await settle();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>("button")];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons.every((button) => button.disabled)).toBe(true);
  });
});

describe("course outline copy and server state", () => {
  it("says that no lesson is written before Start course and that a lesson is written when it is opened", () => {
    mount();
    expect(root.querySelector(".path-outline-note")?.textContent).toContain(PATH_COPY.note);
    expect(PATH_COPY.note).toContain("until you press Start course");
    expect(PATH_COPY.note).toContain("when you open it");
  });

  it("serverDown turns Save and Start off and says why", () => {
    mount(makePath(), true);
    expect(buttonText(PATH_COPY.save).disabled).toBe(true);
    expect(buttonText(PATH_COPY.start).disabled).toBe(true);
    expect(root.querySelector(".path-outline-notice")?.textContent).toBe(PATH_COPY.serverDown);
  });
});

describe("course outline cancel", () => {
  it("an accepted path shows Cancel, which calls onCancelOutline without saving the typed rows", async () => {
    const handlers = mount(makePath({ accepted: true }));
    typeTitle(0, "Not saved");
    buttonText(PATH_COPY.cancel).click();
    await settle();
    expect(handlers.onCancelOutline).toHaveBeenCalledOnce();
    expect(handlers.onSave).not.toHaveBeenCalled();
  });

  it("a path that is not accepted yet has no Cancel control", () => {
    mount(makePath({ accepted: false }));
    const names = [...root.querySelectorAll("button")].map((b) => b.textContent.trim());
    expect(names).not.toContain(PATH_COPY.cancel);
  });
});
