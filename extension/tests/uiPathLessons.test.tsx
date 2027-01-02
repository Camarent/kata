import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawInScope, syncChildren } from "../src/ui/jsx/keptHosts";
import { renderPathLessons, type PathLessonsHandlers } from "../src/ui/panel/pathLessons";
import type { CheckAnswerOut, PathOut } from "../src/coreClientPath";
import { CoreHttpError } from "../src/coreClientErrors";
import { COURSES_TAB_TEXT } from "../src/ui/strings";
import { COURSE_ACTION_TEXT } from "../src/ui/courseStrings";
import { PATH_COPY } from "../src/ui/panel/pathCopy";
import { userMessage } from "../src/ui/userMessage";
import { askConfirm } from "../src/ui/confirm";

vi.mock("../src/ui/confirm", () => ({ askConfirm: vi.fn() }));

type Lesson = PathOut["lessons"][number];

function lesson(id: number, title: string, over: Partial<Lesson> = {}): Lesson {
  return {
    check: [],
    concepts: [{ id: id * 10, label: `Concept ${id}`, state: "new" }],
    error: null,
    id,
    status: "planned",
    title,
    ...over,
  };
}

function makePath(over: Partial<PathOut> = {}): PathOut {
  return {
    accepted: true,
    course_id: 7,
    goal_id: null,
    lessons: [lesson(1, "Intro", { status: "done" }), lesson(2, "Loops"), lesson(3, "Sums")],
    next_lesson_id: 2,
    open_url: "https://learn.example/course/7",
    publish_state: "ready",
    title: "Algebra",
    ...over,
  };
}

const checkResult: CheckAnswerOut = { correct: true, path: makePath(), right_index: 0, state: "known" };

/** Handler spies: each records its calls and resolves at once. */
function handlersStub() {
  return {
    onOpenLesson: vi.fn(async (_lessonId: number): Promise<PathOut> => makePath()),
    onReadLesson: vi.fn(async (_lessonId: number) => {}),
    onAnswer: vi.fn(async (_lessonId: number, _question: number, _choice: number): Promise<CheckAnswerOut> => checkResult),
    onOpenCourse: vi.fn(async (_courseId: number) => {}),
    onEditOutline: vi.fn(() => {}),
    onRemove: vi.fn(async (_courseId: number) => {}),
  } satisfies PathLessonsHandlers;
}

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
  vi.mocked(askConfirm).mockReset();
});

afterEach(() => {
  root.remove();
});

/** How many microtask turns a test waits for the handler promises and the state updates to settle. */
const SETTLE_TURNS = 10;

async function settle(): Promise<void> {
  for (let i = 0; i < SETTLE_TURNS; i++) await Promise.resolve();
}

function mount(path: PathOut = makePath(), serverDown = false, handlers = handlersStub()): ReturnType<typeof handlersStub> {
  root.append(renderPathLessons({ path, serverDown }, handlers));
  return handlers;
}

function buttonNamed(label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find((item) => item.textContent === label);
  if (found === undefined) throw new Error(`no button ${label}`);
  return found;
}

function rowOf(title: string): HTMLElement {
  const row = [...root.querySelectorAll<HTMLElement>("li.path-lesson-row")].find((item) => item.textContent.includes(title));
  if (row === undefined) throw new Error(`no row ${title}`);
  return row;
}

function alertText(): string {
  return root.querySelector("[role=alert]")?.textContent ?? "";
}

describe("renderPathLessons rows", () => {
  it("shows each row's number, title, concept states and its state in words in data-status", () => {
    mount();
    const rows = root.querySelectorAll("li.path-lesson-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain("1.");
    expect(rows[0]?.textContent).toContain("Intro");
    expect(rows[0]?.textContent).toContain("Concept 1: new");
    expect(rows[0]?.querySelector("[data-status]")?.getAttribute("data-status")).toBe("done");
    expect(rows[0]?.querySelector("[data-status]")?.textContent).toBe(PATH_COPY.lessons.states.done);
    expect(rows[1]?.querySelector("[data-status]")?.textContent).toBe(PATH_COPY.lessons.states.planned);
  });

  it("marks the row of next_lesson_id as next", () => {
    mount();
    expect(rowOf("Loops").textContent).toContain(PATH_COPY.lessons.next);
    expect(rowOf("Loops").getAttribute("aria-current")).toBe("step");
    expect(rowOf("Intro").textContent).not.toContain(PATH_COPY.lessons.next);
  });

  it("draws the state words of generating, failed and ready lessons", () => {
    mount(
      makePath({
        lessons: [
          lesson(1, "A", { status: "generating" }),
          lesson(2, "B", { status: "failed", error: "provider_timeout" }),
          lesson(3, "C", { status: "ready" }),
        ],
      }),
    );
    expect(root.querySelector("[data-status=generating]")?.textContent).toBe(PATH_COPY.lessons.states.generating);
    expect(root.querySelector("[data-status=failed]")?.textContent).toBe(PATH_COPY.lessons.states.failed);
    expect(root.querySelector("[data-status=ready]")?.textContent).toBe(PATH_COPY.lessons.states.ready);
  });

  it("shows the new path when the panel redraws the kept screen, as the poll does", () => {
    const draw = (status: Lesson["status"]): void =>
      drawInScope(root, "goals", () => {
        syncChildren(root, [renderPathLessons({ path: makePath({ lessons: [lesson(1, "A", { status })] }), serverDown: false }, handlersStub())]);
      });
    draw("generating");
    draw("ready");
    expect(root.querySelector("[data-status]")?.getAttribute("data-status")).toBe("ready");
  });

  it("draws a title with angle brackets as text, not markup", () => {
    mount(makePath({ lessons: [lesson(1, "<u>Odd</u> title")] }));
    expect(root.querySelector("u")).toBeNull();
    expect(root.textContent).toContain("<u>Odd</u> title");
  });
});

describe("renderPathLessons open and try again", () => {
  it("calls onOpenLesson once with the lesson id from Open lesson", async () => {
    const handlers = mount();
    buttonNamed(PATH_COPY.lessons.openLesson).click();
    await settle();
    expect(handlers.onOpenLesson).toHaveBeenCalledTimes(1);
    expect(handlers.onOpenLesson).toHaveBeenCalledWith(2);
  });

  it("calls onOpenLesson from Try again on a failed lesson", async () => {
    const handlers = mount(makePath({ lessons: [lesson(5, "Broken", { status: "failed", error: "x" })] }));
    buttonNamed(PATH_COPY.lessons.tryAgain).click();
    await settle();
    expect(handlers.onOpenLesson).toHaveBeenCalledWith(5);
  });

  it("keeps Open lesson off while its call runs", async () => {
    let finish: (value: PathOut) => void = () => {};
    const handlers = handlersStub();
    handlers.onOpenLesson.mockImplementation(() => new Promise<PathOut>((resolve) => (finish = resolve)));
    mount(makePath(), false, handlers);
    buttonNamed(PATH_COPY.lessons.openLesson).click();
    await settle();
    expect(buttonNamed(PATH_COPY.lessons.openLesson).disabled).toBe(true);
    finish(makePath());
    await settle();
    expect(buttonNamed(PATH_COPY.lessons.openLesson).disabled).toBe(false);
  });

  it("shows the refusal copy for a 409 with a known code and brings the buttons back", async () => {
    const handlers = handlersStub();
    handlers.onOpenLesson.mockRejectedValue(new CoreHttpError(409, "lesson_not_ready", "not yet"));
    mount(makePath(), false, handlers);
    buttonNamed(PATH_COPY.lessons.openLesson).click();
    await settle();
    expect(alertText()).toBe(PATH_COPY.refusals.lesson_not_ready);
    expect(buttonNamed(PATH_COPY.lessons.openLesson).disabled).toBe(false);
  });

  it("shows the refusal copy for a 409 no_sources", async () => {
    const handlers = handlersStub();
    handlers.onOpenLesson.mockRejectedValue(new CoreHttpError(409, "no_sources", "none"));
    mount(makePath(), false, handlers);
    buttonNamed(PATH_COPY.lessons.openLesson).click();
    await settle();
    expect(alertText()).toBe(PATH_COPY.refusals.no_sources);
  });

  it("shows the refusal copy for a 409 outline_not_started", async () => {
    const handlers = handlersStub();
    handlers.onOpenLesson.mockRejectedValue(new CoreHttpError(409, "outline_not_started", "start"));
    mount(makePath(), false, handlers);
    buttonNamed(PATH_COPY.lessons.openLesson).click();
    await settle();
    expect(alertText()).toBe(PATH_COPY.refusals.outline_not_started);
  });

  it("shows the refusal copy for a 409 already_answered on a check", async () => {
    const handlers = handlersStub();
    handlers.onAnswer.mockRejectedValue(new CoreHttpError(409, "already_answered", "again"));
    mount(makePath({ lessons: [lesson(4, "Check", { status: "ready", check: [{ answered: false, choice: null, choices: ["p", "q"], concept_id: 40, correct: null, index: 0, question: "?", right_index: null }] })] }), false, handlers);
    root.querySelectorAll<HTMLInputElement>("input[type=radio]")[0]?.click();
    await settle();
    buttonNamed(PATH_COPY.lessons.check.answer).click();
    await settle();
    expect(alertText()).toBe(PATH_COPY.refusals.already_answered);
  });

  it("shows the userMessage text for another error", async () => {
    const handlers = handlersStub();
    const failure = new CoreHttpError(500, "boom", "x");
    handlers.onOpenLesson.mockRejectedValue(failure);
    mount(makePath(), false, handlers);
    buttonNamed(PATH_COPY.lessons.openLesson).click();
    await settle();
    expect(alertText()).toBe(userMessage(failure));
  });

  it("turns Open lesson, Try again and Answer off and shows the server-down line while serverDown is set", () => {
    mount(
      makePath({
        lessons: [lesson(1, "A"), lesson(2, "B", { status: "failed", error: "x" }), lesson(3, "C", { status: "ready", check: [{ answered: false, choice: null, choices: ["p", "q"], concept_id: 40, correct: null, index: 0, question: "?", right_index: null }] })],
      }),
      true,
    );
    expect(buttonNamed(PATH_COPY.lessons.openLesson).disabled).toBe(true);
    expect(buttonNamed(PATH_COPY.lessons.tryAgain).disabled).toBe(true);
    expect(root.querySelector("input[type=radio]")).not.toBeNull();
    expect(root.querySelector("fieldset button")).not.toBeNull();
    expect((root.querySelector("fieldset button") as HTMLButtonElement).disabled).toBe(true);
    expect(root.textContent).toContain(PATH_COPY.serverDown);
  });
});

describe("renderPathLessons read and publish", () => {
  it("calls onReadLesson with the lesson id from Read on the course site", () => {
    const handlers = mount(makePath({ lessons: [lesson(1, "Intro", { status: "ready" })] }));
    buttonNamed(PATH_COPY.lessons.readLesson).click();
    expect(handlers.onReadLesson).toHaveBeenCalledWith(1);
  });

  it("turns Read off and says the course is not on the course site when there is no open_url", () => {
    mount(makePath({ open_url: null, lessons: [lesson(1, "Intro", { status: "done" })], publish_state: "building" }));
    expect(buttonNamed(PATH_COPY.lessons.readLesson).disabled).toBe(true);
    expect(rowOf("Intro").textContent).toContain(PATH_COPY.lessons.notOnSite);
  });

  it("says publishing failed when the publish failed and there is no open_url", () => {
    mount(makePath({ open_url: null, lessons: [lesson(1, "Intro", { status: "ready" })], publish_state: "failed" }));
    expect(rowOf("Intro").textContent).toContain(PATH_COPY.lessons.publishFailed);
  });

  it("offers Start exam on a published path and calls onOpenCourse with the course id", () => {
    const handlers = mount();
    buttonNamed(PATH_COPY.lessons.startExam).click();
    expect(handlers.onOpenCourse).toHaveBeenCalledWith(7);
  });

  it("does not offer Start exam on a path that is not published", () => {
    mount(makePath({ publish_state: "draft", open_url: null }));
    expect([...root.querySelectorAll("button")].some((item) => item.textContent === PATH_COPY.lessons.startExam)).toBe(false);
  });

  it("shows the exam's not-ready line under the buttons when onOpenCourse refuses as not published", async () => {
    const handlers = handlersStub();
    handlers.onOpenCourse.mockRejectedValue(new Error(COURSES_TAB_TEXT.notPublished));
    mount(makePath(), false, handlers);
    buttonNamed(PATH_COPY.lessons.startExam).click();
    await settle();
    expect(root.textContent).toContain(COURSE_ACTION_TEXT.notReady);
  });
});

describe("renderPathLessons answers", () => {
  it("calls onAnswer with the lesson id, the question and the chosen choice", async () => {
    const handlers = mount(makePath({ lessons: [lesson(4, "Check", { status: "ready", check: [{ answered: false, choice: null, choices: ["p", "q"], concept_id: 40, correct: null, index: 0, question: "?", right_index: null }] })] }));
    const radio = root.querySelectorAll<HTMLInputElement>("input[type=radio]")[1];
    radio?.click();
    await settle();
    buttonNamed(PATH_COPY.lessons.check.answer).click();
    await settle();
    expect(handlers.onAnswer).toHaveBeenCalledTimes(1);
    expect(handlers.onAnswer).toHaveBeenCalledWith(4, 0, 1);
  });
});

describe("renderPathLessons course actions", () => {
  it("calls onEditOutline from Edit outline", () => {
    const handlers = mount();
    buttonNamed(PATH_COPY.lessons.editOutline).click();
    expect(handlers.onEditOutline).toHaveBeenCalledTimes(1);
  });

  it("does not remove the course when the confirm is declined", async () => {
    vi.mocked(askConfirm).mockResolvedValue(false);
    const handlers = mount();
    buttonNamed(PATH_COPY.lessons.removeCourse).click();
    await settle();
    expect(askConfirm).toHaveBeenCalledTimes(1);
    expect(handlers.onRemove).not.toHaveBeenCalled();
  });

  it("calls onRemove with the course id once the confirm is accepted", async () => {
    vi.mocked(askConfirm).mockResolvedValue(true);
    const handlers = mount();
    buttonNamed(PATH_COPY.lessons.removeCourse).click();
    await settle();
    expect(handlers.onRemove).toHaveBeenCalledWith(7);
  });
});

describe("renderPathLessons know line per question", () => {
  /** An answered check question on `conceptId`, wrong or right. */
  function answeredOn(index: number, conceptId: number, correct: boolean): PathOut["lessons"][number]["check"][number] {
    return { answered: true, choice: 0, choices: ["p", "q"], concept_id: conceptId, correct, index, question: `Q${index}`, right_index: correct ? 0 : 1 };
  }

  /** A two-concept lesson: concept 1 is known, concept 2 is new; one question on each. */
  function twoConceptLesson(firstCorrect: boolean, secondCorrect: boolean): Lesson {
    return lesson(4, "Two", {
      status: "ready",
      concepts: [
        { id: 1, label: "A", state: "known" },
        { id: 2, label: "B", state: "new" },
      ],
      check: [answeredOn(0, 1, firstCorrect), answeredOn(1, 2, secondCorrect)],
    });
  }

  it("does not say a concept is known when the wrong question is on a concept that is not known", () => {
    mount(makePath({ lessons: [twoConceptLesson(true, false)] }));
    const [firstQuestion, secondQuestion] = root.querySelectorAll("fieldset");
    expect(firstQuestion?.textContent).not.toContain(PATH_COPY.lessons.check.askKnown);
    expect(secondQuestion?.textContent).not.toContain(PATH_COPY.lessons.check.askKnown);
  });

  it("says a concept is known on the wrong question that checks it", () => {
    mount(makePath({ lessons: [twoConceptLesson(false, true)] }));
    const [firstQuestion, secondQuestion] = root.querySelectorAll("fieldset");
    expect(firstQuestion?.textContent).toContain(PATH_COPY.lessons.check.askKnown);
    expect(secondQuestion?.textContent).not.toContain(PATH_COPY.lessons.check.askKnown);
  });
});
