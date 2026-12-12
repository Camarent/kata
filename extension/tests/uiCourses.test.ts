import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreOfflineError, type CourseSummary } from "../src/coreClient";
import type { CourseConcept } from "../src/coreClientCourses";
import type { PanelHandlers } from "../src/sidepanel";
import { renderCourseDetail, renderCourseRegenerate } from "../src/ui/panel/courseDetail";
import { renderCourseGenerate } from "../src/ui/panel/courseGenerate";
import type { PanelMessage, PanelReply } from "../src/messages";
import { courseHandlers } from "../src/sidepanelCourse";
import { renderCoursesView } from "../src/sidepanelCoursesView";
import type { PanelState } from "../src/sidepanelState";
import { renderCoursePage } from "../src/ui/panel/coursePage";
import { renderCoursesTab } from "../src/ui/panel/coursesTab";
import {
  REVIEW_TEXT,
  TEXT_COURSE_DETAIL,
  TEXT_COURSE_GENERATE,
  TEXT_COURSE_PAGE,
  TEXT_COURSE_REGENERATE,
  TEXT_COURSES_TAB,
  TEXT_LIST_EDIT,
} from "../src/ui/strings";
import { failureMessage } from "../src/ui/failureMessages";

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

const TWO_CONCEPTS: CourseConcept[] = [
  { id: 1, label: "Vectors", state: "known", mastery: 0.85 },
  { id: 2, label: "Matrices", state: "new", mastery: 0.1 },
];

function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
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
    ...overrides,
  };
}

/** Button with the given visible text inside root; fails the test when there is none. */
function buttonNamed(root: HTMLElement, text: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** Text of every element of root matching the selector, in document order. */
function textsOf(root: HTMLElement, selector: string): (string | null)[] {
  return [...root.querySelectorAll(selector)].map((node) => node.textContent);
}

/** Types the title into the generate form's title input; fails the test when there is none. */
function fillTitle(root: HTMLElement, value: string): void {
  const input = root.querySelector<HTMLInputElement>("input[name=title]");
  if (input === null) throw new Error("no title input");
  input.value = value;
}

/** Lets pending promise handlers settle. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("courses tab, one test per inventory state", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("lists each ready course with Open course", () => {
    const h = handlers();
    root.append(renderCoursesTab(h, { courses: [course], loadFailed: false, serverDown: false, onGenerate: vi.fn() }));
    expect(textsOf(root, "h2")).toEqual([TEXT_COURSES_TAB[0]]);
    expect(textsOf(root, "li span")).toEqual(["Linear algebra", "Version 2"]);
    buttonNamed(root, TEXT_COURSES_TAB[5]).click();
    expect(h.onOpenCoursePreview).toHaveBeenCalledWith(7);
  });

  it("shows the course version from the course, not a constant", () => {
    root.append(renderCoursesTab(handlers(), { courses: [{ ...course, version: 3 }], loadFailed: false, serverDown: false, onGenerate: vi.fn() }));
    expect(textsOf(root, "li span")).toEqual(["Linear algebra", "Version 3"]);
  });

  it("shows the empty text when there are no courses and no lists", () => {
    root.append(renderCoursesTab(handlers(), { courses: [], loadFailed: false, serverDown: false, onGenerate: vi.fn(), lists: [] }));
    expect(textsOf(root, "p.empty")).toEqual([TEXT_COURSES_TAB[3], TEXT_COURSES_TAB[4]]);
  });

  it("draws no empty-lists line while the lists are not loaded", () => {
    root.append(renderCoursesTab(handlers(), { courses: [course], loadFailed: false, serverDown: false, onGenerate: vi.fn() }));
    expect(textsOf(root, "p.empty")).toEqual([]);
  });

  it("New list in the top row calls onNewList", () => {
    const onNewList = vi.fn();
    root.append(renderCoursesTab(handlers(), { courses: [course], loadFailed: false, serverDown: false, onGenerate: vi.fn(), onNewList }));
    buttonNamed(root, TEXT_COURSES_TAB[7]).click();
    expect(onNewList).toHaveBeenCalledTimes(1);
  });

  it("lists each named list in the Lists section with an Open list button that calls onOpenList", () => {
    const onOpenList = vi.fn();
    root.append(
      renderCoursesTab(handlers(), {
        courses: [],
        loadFailed: false,
        serverDown: false,
        onGenerate: vi.fn(),
        lists: [
          { id: 1, name: "Week 1", item_count: 3 },
          { id: 2, name: "Week 2", item_count: 0 },
        ],
        onOpenList,
      }),
    );
    expect(root.querySelector("section.lists-section h3")?.textContent).toBe(TEXT_COURSES_TAB[1]);
    expect(textsOf(root, ".lists-list .list-card > span:first-child")).toEqual(["Week 1", "Week 2"]);
    expect(textsOf(root, ".lists-list .list-count")).toEqual(["3", "0"]);
    buttonNamed(root, TEXT_COURSES_TAB[6]).click();
    expect(onOpenList).toHaveBeenCalledWith("Week 1");
    expect(textsOf(root, "p.empty")).toEqual([TEXT_COURSES_TAB[3]]);
  });

  it("deletes the course from its preview after confirm, then goes back to the list", async () => {
    const h = handlers();
    const onBack = vi.fn();
    root.append(renderCourseDetail(h, { course, concepts: TWO_CONCEPTS, loadFailed: false, onBack, onRegenerate: vi.fn() }));
    buttonNamed(root, TEXT_COURSES_TAB[25]).click();
    const yes = root.querySelector<HTMLButtonElement>(".confirm-yes");
    if (yes === null) throw new Error("no confirm box");
    yes.click();
    await flush();
    expect(h.onDeleteCourse).toHaveBeenCalledWith(7);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps the course preview when the delete is cancelled", async () => {
    const h = handlers();
    const onBack = vi.fn();
    root.append(renderCourseDetail(h, { course, concepts: TWO_CONCEPTS, loadFailed: false, onBack, onRegenerate: vi.fn() }));
    buttonNamed(root, TEXT_COURSES_TAB[25]).click();
    const no = root.querySelector<HTMLButtonElement>(".confirm-no");
    if (no === null) throw new Error("no confirm box");
    no.click();
    await flush();
    expect(h.onDeleteCourse).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
    expect(root.querySelector(".confirm")).toBeNull();
  });

  it("shows the could-not-delete text on the preview when the delete fails, and keeps the preview", async () => {
    const onBack = vi.fn();
    const h = handlers({ onDeleteCourse: vi.fn(async () => { throw new Error("boom"); }) });
    root.append(renderCourseDetail(h, { course, concepts: TWO_CONCEPTS, loadFailed: false, onBack, onRegenerate: vi.fn() }));
    buttonNamed(root, TEXT_COURSES_TAB[25]).click();
    root.querySelector<HTMLButtonElement>(".confirm-yes")?.click();
    await flush();
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSES_TAB[28]]);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("shows the could-not-load text in place of the list", () => {
    root.append(renderCoursesTab(handlers(), { courses: [course], loadFailed: true, serverDown: false, onGenerate: vi.fn() }));
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSES_TAB[23]]);
    expect(root.querySelector("ul")).toBeNull();
  });

  it("turns Generate course off and shows the server-down text when the core is down", () => {
    root.append(renderCoursesTab(handlers(), { courses: [], loadFailed: false, serverDown: true, onGenerate: vi.fn() }));
    expect(buttonNamed(root, TEXT_COURSES_TAB[8]).disabled).toBe(true);
    expect(textsOf(root, "p.notice")).toEqual([TEXT_COURSES_TAB[24]]);
  });

  it("opens the generate screen from Generate course", () => {
    const onGenerate = vi.fn();
    root.append(renderCoursesTab(handlers(), { courses: [], loadFailed: false, serverDown: false, onGenerate }));
    buttonNamed(root, TEXT_COURSES_TAB[8]).click();
    expect(onGenerate).toHaveBeenCalledTimes(1);
  });

  it("disables Open course when the core is down", () => {
    root.append(renderCoursesTab(handlers(), { courses: [course], loadFailed: false, serverDown: true, onGenerate: vi.fn() }));
    expect(buttonNamed(root, TEXT_COURSES_TAB[5]).disabled).toBe(true);
  });

  it("disables the preview Delete when the core is down", () => {
    root.append(renderCourseDetail(handlers(), { course, concepts: TWO_CONCEPTS, loadFailed: false, serverDown: true, onBack: vi.fn(), onRegenerate: vi.fn() }));
    expect(buttonNamed(root, TEXT_COURSES_TAB[25]).disabled).toBe(true);
  });

  it("shows the userMessage copy, not the raw error text, when opening a course fails", async () => {
    const h = handlers({ onOpenCoursePreview: vi.fn(async () => { throw new Error("secret detail 500"); }) });
    root.append(renderCoursesTab(h, { courses: [course], loadFailed: false, serverDown: false, onGenerate: vi.fn() }));
    buttonNamed(root, TEXT_COURSES_TAB[5]).click();
    await flush();
    expect(textsOf(root, "p.error")).toEqual([failureMessage("unknown").message]);
  });
});

describe("course generate, one test per inventory state", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("shows the heading, the notes and the buttons", () => {
    root.append(renderCourseGenerate(handlers(), { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    expect(textsOf(root, "h2")).toEqual([TEXT_COURSE_GENERATE[0]]);
    expect(textsOf(root, "p:not(.error)")).toEqual([
      TEXT_COURSE_GENERATE[1],
      TEXT_COURSE_GENERATE[2],
      TEXT_COURSE_GENERATE[3],
      TEXT_COURSE_GENERATE[5],
    ]);
    expect(root.querySelector("label")?.textContent).toBe(TEXT_COURSE_GENERATE[4]);
    expect(root.querySelector<HTMLInputElement>("label input")?.disabled).toBe(true);
    expect(buttonNamed(root, TEXT_COURSE_GENERATE[6]).disabled).toBe(false);
  });

  it("sends the typed title to onCreateCourse on submit", async () => {
    const h = handlers();
    root.append(renderCourseGenerate(h, { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    const input = root.querySelector<HTMLInputElement>("input[name=title]");
    if (input === null) throw new Error("no title input");
    input.value = "  Algebra  ";
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(h.onCreateCourse).toHaveBeenCalledWith("Algebra");
  });

  it("shows Generating... and disables the button while the request runs", () => {
    const h = handlers({ onCreateCourse: vi.fn(() => new Promise<void>(() => {})) });
    root.append(renderCourseGenerate(h, { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    fillTitle(root, "Algebra");
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    const submit = root.querySelector<HTMLButtonElement>("button[type=submit]");
    expect(submit?.textContent).toBe(TEXT_COURSE_GENERATE[8]);
    expect(submit?.disabled).toBe(true);
  });

  it("shows the could-not-generate text when the request fails", async () => {
    const h = handlers({ onCreateCourse: vi.fn(async () => { throw new Error("boom"); }) });
    root.append(renderCourseGenerate(h, { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    fillTitle(root, "Algebra");
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_GENERATE[9]]);
  });

  it("shows the server-down text when the core is offline", async () => {
    const h = handlers({ onCreateCourse: vi.fn(async () => { throw new CoreOfflineError(); }) });
    root.append(renderCourseGenerate(h, { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    fillTitle(root, "Algebra");
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_GENERATE[10]]);
  });

  it("refuses an empty title before the request and shows the give-a-title text", async () => {
    const h = handlers();
    root.append(renderCourseGenerate(h, { serverDown: false, onCancel: vi.fn(), onDone: vi.fn() }));
    const input = root.querySelector<HTMLInputElement>("input[name=title]");
    if (input === null) throw new Error("no title input");
    input.value = "   ";
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(h.onCreateCourse).not.toHaveBeenCalled();
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_GENERATE[11]]);
  });

  it("calls onDone once the course is queued", async () => {
    const onDone = vi.fn();
    const h = handlers();
    root.append(renderCourseGenerate(h, { serverDown: false, onCancel: vi.fn(), onDone }));
    const input = root.querySelector<HTMLInputElement>("input[name=title]");
    if (input === null) throw new Error("no title input");
    input.value = "Algebra";
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("disables Generate when the core is down", () => {
    root.append(renderCourseGenerate(handlers(), { serverDown: true, onCancel: vi.fn(), onDone: vi.fn() }));
    expect(buttonNamed(root, TEXT_COURSE_GENERATE[6]).disabled).toBe(true);
  });
});

describe("course preview and regenerate, one test per inventory state", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("preview shows the title, the start note and one row per concept with its chip, mastery bar and disabled start select", () => {
    const h = handlers();
    root.append(renderCourseDetail(h, { course, concepts: TWO_CONCEPTS, loadFailed: false, onBack: vi.fn(), onRegenerate: vi.fn() }));
    expect(textsOf(root, "h2")).toEqual([TEXT_COURSE_DETAIL[0]]);
    expect(textsOf(root, "h3")).toEqual(["Linear algebra"]);
    expect(textsOf(root, "p.course-version")).toEqual(["Version 2"]);
    root.replaceChildren();
    root.append(renderCourseDetail(h, { course: { ...course, version: 3 }, concepts: TWO_CONCEPTS, loadFailed: false, onBack: vi.fn(), onRegenerate: vi.fn() }));
    expect(textsOf(root, "p.course-version")).toEqual(["Version 3"]);
    root.replaceChildren();
    root.append(renderCourseDetail(h, { course, concepts: TWO_CONCEPTS, loadFailed: false, onBack: vi.fn(), onRegenerate: vi.fn() }));
    expect(textsOf(root, "li span.label")).toEqual(["Vectors", "Matrices"]);
    expect(textsOf(root, "li span.sg")).toEqual([REVIEW_TEXT.known, REVIEW_TEXT.new]);
    const widths = [...root.querySelectorAll<HTMLElement>("li .bar i")].map((node) => node.style.width);
    expect(widths).toEqual(["85%", "10%"]);
    const selects = [...root.querySelectorAll<HTMLSelectElement>("li select")];
    expect(selects).toHaveLength(2);
    for (const select of selects) expect(select.disabled).toBe(true);
  });

  it("preview Start exam and Open course page reach onOpenCourse, Regenerate and Back reach their exits", () => {
    const h = handlers();
    const onRegenerate = vi.fn();
    const onBack = vi.fn();
    root.append(renderCourseDetail(h, { course, concepts: TWO_CONCEPTS, loadFailed: false, onBack, onRegenerate }));
    buttonNamed(root, TEXT_COURSE_DETAIL[5]).click();
    expect(h.onOpenCourse).toHaveBeenCalledWith(7);
    buttonNamed(root, TEXT_COURSE_DETAIL[3]).click();
    expect(h.onOpenCourse).toHaveBeenCalledTimes(2);
    buttonNamed(root, TEXT_COURSE_DETAIL[4]).click();
    expect(onRegenerate).toHaveBeenCalledTimes(1);
    buttonNamed(root, TEXT_COURSE_DETAIL[6]).click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("preview shows the could-not-load text and no rows when the load fails, and disables the course actions", () => {
    root.append(renderCourseDetail(handlers(), { course, concepts: [], loadFailed: true, onBack: vi.fn(), onRegenerate: vi.fn() }));
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_DETAIL[8]]);
    expect(root.querySelector("li")).toBeNull();
    expect(buttonNamed(root, TEXT_COURSE_DETAIL[3]).disabled).toBe(true);
    expect(buttonNamed(root, TEXT_COURSE_DETAIL[4]).disabled).toBe(true);
  });

  it("regenerate shows the warning, the carried and new notes", () => {
    root.append(renderCourseRegenerate(handlers(), { course, onCancel: vi.fn(), onDone: vi.fn() }));
    expect(textsOf(root, "h2")).toEqual([TEXT_COURSE_REGENERATE[0]]);
    expect(textsOf(root, "p:not(.error)")).toEqual([
      TEXT_COURSE_REGENERATE[1],
      TEXT_COURSE_REGENERATE[3],
      TEXT_COURSE_REGENERATE[5],
      TEXT_COURSE_REGENERATE[6],
    ]);
  });

  it("regenerate calls onRegenerateCourse with the course id, not onCreateCourse", async () => {
    const h = handlers();
    root.append(renderCourseRegenerate(h, { course, onCancel: vi.fn(), onDone: vi.fn() }));
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(h.onRegenerateCourse).toHaveBeenCalledWith(course.id);
    expect(h.onCreateCourse).not.toHaveBeenCalled();
  });

  it("regenerate shows the could-not-regenerate text when the request fails", async () => {
    const h = handlers({ onRegenerateCourse: vi.fn(async () => { throw new Error("boom"); }) });
    root.append(renderCourseRegenerate(h, { course, onCancel: vi.fn(), onDone: vi.fn() }));
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_REGENERATE[9]]);
  });

  it("regenerate shows the server-down text when the core is offline", async () => {
    const h = handlers({ onRegenerateCourse: vi.fn(async () => { throw new CoreOfflineError(); }) });
    root.append(renderCourseRegenerate(h, { course, onCancel: vi.fn(), onDone: vi.fn() }));
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_GENERATE[10]]);
  });

  it("regenerate disables Regenerate while the request runs", () => {
    const h = handlers({ onRegenerateCourse: vi.fn(() => new Promise<void>(() => {})) });
    root.append(renderCourseRegenerate(h, { course, onCancel: vi.fn(), onDone: vi.fn() }));
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    const submit = root.querySelector<HTMLButtonElement>("button[type=submit]");
    expect(submit?.disabled).toBe(true);
  });

  it("regenerate calls onDone once the request is accepted", async () => {
    const onDone = vi.fn();
    root.append(renderCourseRegenerate(handlers(), { course, onCancel: vi.fn(), onDone }));
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("regenerate Cancel calls onCancel", () => {
    const onCancel = vi.fn();
    root.append(renderCourseRegenerate(handlers(), { course, onCancel, onDone: vi.fn() }));
    buttonNamed(root, TEXT_COURSE_REGENERATE[8]).click();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("course page concepts through the panel handlers", () => {
  let root: HTMLElement;
  const linked = { id: 7, title: "Linear algebra", version: 2 };

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("Open course sends panel:courseConcepts and the page shows one row per concept with its state chip", async () => {
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
      message.type === "panel:courseConcepts" ? { ok: true, data: TWO_CONCEPTS } : { ok: true },
    );
    const state: PanelState = { courses: [linked] };
    const { onOpenCourse } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await onOpenCourse(7);
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:courseConcepts", courseId: 7 });
    root.append(renderCoursesView(state, handlers()));
    expect(textsOf(root, "li span.label")).toEqual(["Vectors", "Matrices"]);
    expect(textsOf(root, "li span.sg")).toEqual([REVIEW_TEXT.known, REVIEW_TEXT.new]);
    expect(textsOf(root, "p.course-progress")).toEqual(["1 of 2 known"]);
  });

  it("a refused concepts load shows the could-not-load line and keeps Back to panel usable", async () => {
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
      message.type === "panel:courseConcepts" ? { ok: false, error: "core down" } : { ok: true },
    );
    const state: PanelState = { courses: [linked] };
    const { onOpenCourse } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await onOpenCourse(7);
    root.append(renderCoursesView(state, handlers()));
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_PAGE[3]]);
    expect(root.querySelector("li")).toBeNull();
    expect(buttonNamed(root, TEXT_COURSE_PAGE[2]).disabled).toBe(false);
  });

  it("a rejected concepts request shows the could-not-load line, not the no-concepts line", async () => {
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> => {
      if (message.type === "panel:courseConcepts") throw new Error("background reloaded");
      return { ok: true };
    });
    const state: PanelState = { courses: [linked] };
    const { onOpenCourse } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await onOpenCourse(7);
    root.append(renderCoursesView(state, handlers()));
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_PAGE[3]]);
    expect(root.querySelector("p.empty")).toBeNull();
  });

  it("while the concepts load the page shows no rows and no no-concepts line", async () => {
    const sendMessage = vi.fn((message: PanelMessage): Promise<PanelReply> => {
      // The concepts request never answers in this test: the page stays in its loading state.
      if (message.type === "panel:courseConcepts") return new Promise<PanelReply>(() => undefined);
      return Promise.resolve({ ok: true });
    });
    const state: PanelState = { courses: [linked] };
    const { onOpenCourse } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    void onOpenCourse(7);
    await new Promise((resolve) => setTimeout(resolve, 0));
    root.append(renderCoursesView(state, handlers()));
    expect(root.querySelector("section.course-page h2")?.textContent).toBe("Linear algebra");
    expect(root.querySelector("p.empty")).toBeNull();
    expect(root.querySelector("li")).toBeNull();
    expect(root.querySelector("p.error")).toBeNull();
  });
});

describe("course preview through the panel handlers", () => {
  let root: HTMLElement;
  const linked = { id: 7, title: "Linear algebra", version: 2 };

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("Open course sends panel:courseConcepts and renderCoursesView routes course-detail with the concept rows", async () => {
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
      message.type === "panel:courseConcepts" ? { ok: true, data: TWO_CONCEPTS } : { ok: true },
    );
    const state: PanelState = { courses: [linked] };
    const { onOpenCoursePreview } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await onOpenCoursePreview(7);
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:courseConcepts", courseId: 7 });
    root.append(renderCoursesView(state, handlers()));
    expect(root.querySelector("section.course-detail h3")?.textContent).toBe("Linear algebra");
    expect(textsOf(root, "li span.label")).toEqual(["Vectors", "Matrices"]);
    expect(textsOf(root, "li span.sg")).toEqual([REVIEW_TEXT.known, REVIEW_TEXT.new]);
  });

  it("Open course page from the preview, then Back, returns to the Courses list, not the preview", async () => {
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
      message.type === "panel:courseConcepts" ? { ok: true, data: TWO_CONCEPTS } : { ok: true },
    );
    const state: PanelState = { courses: [linked] };
    const course = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await course.onOpenCoursePreview(7);
    await course.onOpenCourse(7);
    course.onCloseCourse();
    root.append(renderCoursesView(state, handlers()));
    expect(root.querySelector("section.courses-tab")).not.toBeNull();
    expect(root.querySelector("section.course-detail")).toBeNull();
  });

  it("a refused preview load shows the could-not-load line, never an empty ready list", async () => {
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
      message.type === "panel:courseConcepts" ? { ok: false, error: "core down" } : { ok: true },
    );
    const state: PanelState = { courses: [linked] };
    const { onOpenCoursePreview } = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await onOpenCoursePreview(7);
    root.append(renderCoursesView(state, handlers()));
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_DETAIL[8]]);
    expect(root.querySelector("li")).toBeNull();
  });

  it("Back clears the preview field and Regenerate opens the course-regenerate screen", async () => {
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
      message.type === "panel:courseConcepts" ? { ok: true, data: TWO_CONCEPTS } : { ok: true },
    );
    const state: PanelState = { courses: [linked] };
    const course = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    await course.onOpenCoursePreview(7);
    course.onOpenCourseRegenerate(7);
    root.append(renderCoursesView(state, handlers()));
    expect(root.querySelector("form.course-regenerate")).not.toBeNull();
    course.onCloseCourseRegenerate();
    root.replaceChildren();
    root.append(renderCoursesView(state, handlers()));
    expect(root.querySelector("section.course-detail")).not.toBeNull();
    course.onCloseCoursePreview();
    expect(state.coursePreview).toBeNull();
  });
});

describe("course page, one test per inventory state", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("lists each concept with its label and its state chip, and calls onBack from Back to panel", () => {
    const onBack = vi.fn();
    root.append(renderCoursePage({ title: "Linear algebra", concepts: TWO_CONCEPTS, loadFailed: false, onBack }));
    expect(textsOf(root, "h3")).toEqual([TEXT_COURSE_PAGE[0]]);
    expect(textsOf(root, "li span.label")).toEqual(["Vectors", "Matrices"]);
    expect(textsOf(root, "li span.sg")).toEqual([REVIEW_TEXT.known, REVIEW_TEXT.new]);
    buttonNamed(root, TEXT_COURSE_PAGE[2]).click();
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("shows the known-of-total progress and a bar with the known count", () => {
    root.append(renderCoursePage({ title: "Linear algebra", concepts: TWO_CONCEPTS, loadFailed: false, onBack: vi.fn() }));
    expect(textsOf(root, "p.course-progress")).toEqual(["1 of 2 known"]);
    const bar = root.querySelector<HTMLProgressElement>("progress.course-bar");
    expect([bar?.value, bar?.max]).toEqual([1, 2]);
  });

  it("uses a section with no nested main and no h1", () => {
    root.append(renderCoursePage({ title: "Linear algebra", concepts: TWO_CONCEPTS, loadFailed: false, onBack: vi.fn() }));
    expect(root.querySelector("main")).toBeNull();
    expect(root.querySelector("section.course-page")).not.toBeNull();
    expect(root.querySelector("h1")).toBeNull();
  });

  it("shows the no-concepts text when the course has no concepts", () => {
    root.append(renderCoursePage({ title: "Linear algebra", concepts: [], loadFailed: false, onBack: vi.fn() }));
    expect(textsOf(root, "p.empty")).toEqual([TEXT_COURSE_PAGE[5]]);
    expect(root.querySelector("ul")).toBeNull();
    expect(root.querySelector("progress")).toBeNull();
  });

  it("does not render Start exam", () => {
    root.append(renderCoursePage({ title: "Linear algebra", concepts: TWO_CONCEPTS, loadFailed: false, onBack: vi.fn() }));
    expect([...root.querySelectorAll("button")].map((b) => b.textContent)).toEqual([TEXT_COURSE_PAGE[2]]);
  });

  it("shows the could-not-load text in place of the concepts", () => {
    root.append(renderCoursePage({ title: "Linear algebra", concepts: [], loadFailed: true, onBack: vi.fn() }));
    expect(textsOf(root, "p.error")).toEqual([TEXT_COURSE_PAGE[3]]);
    expect(root.querySelector("ul")).toBeNull();
  });
});

describe("new list screen through the panel handlers", () => {
  let root: HTMLElement;
  const linked = { id: 7, title: "Linear algebra", version: 2 };
  const lists = [{ id: 1, name: "Week 1", item_count: 3 }];

  /** Button with the given label among the wa-button hosts; fails the test when there is none. */
  function waButton(label: string): HTMLElement {
    const found = [...root.querySelectorAll<HTMLElement>("wa-button")].find((b) => b.textContent === label);
    if (found === undefined) throw new Error(`no button "${label}"`);
    return found;
  }

  /** Handlers wired to the real course handlers, with a sendMessage fake answering per message type. */
  function wired(sendMessage: ReturnType<typeof vi.fn>, state: PanelState) {
    const course = courseHandlers({ api: { runtime: { sendMessage } }, state, draw: vi.fn() });
    return handlers({ onNewList: course.onNewList, onCloseListCreate: course.onCloseListCreate, onCreateList: course.onCreateList });
  }

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("New list opens the list-edit screen with no error and sends no create call", () => {
    const sendMessage = vi.fn(async (): Promise<PanelReply> => ({ ok: true, data: lists }));
    const state: PanelState = { courses: [linked], lists };
    root.append(renderCoursesView(state, wired(sendMessage, state)));
    buttonNamed(root, TEXT_COURSES_TAB[7]).click();
    root.replaceChildren();
    root.append(renderCoursesView(state, wired(sendMessage, state)));
    expect(root.querySelector("section.list-edit")).not.toBeNull();
    expect(root.querySelector("p.error")).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("Save sends panel:createList with the trimmed name, reloads the lists and returns to the Courses tab", async () => {
    const created = { id: 2, name: "Week 2", item_count: 0 };
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> => {
      if (message.type === "panel:createList") return { ok: true, data: created };
      if (message.type === "panel:lists") return { ok: true, data: [...lists, created] };
      return { ok: true };
    });
    const state: PanelState = { courses: [linked], lists };
    const h = wired(sendMessage, state);
    state.listCreate = { name: "", error: null };
    root.append(renderCoursesView(state, h));
    (root.querySelector("wa-input") as HTMLInputElement).value = "  Week 2  ";
    waButton(TEXT_LIST_EDIT[1]).click();
    await flush();
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:createList", name: "Week 2" });
    expect(sendMessage).toHaveBeenCalledWith({ type: "panel:lists" });
    expect(state.listCreate).toBeNull();
    expect(state.lists).toEqual([...lists, created]);
    root.replaceChildren();
    root.append(renderCoursesView(state, h));
    expect(root.querySelector("section.courses-tab")).not.toBeNull();
    expect(textsOf(root, ".lists-list .list-card > span:first-child")).toEqual(["Week 1", "Week 2"]);
  });

  it("a duplicate name (409) keeps the screen with the duplicate line", async () => {
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
      message.type === "panel:createList"
        ? { ok: false, error: "list name already taken", status: 409, code: "duplicate" }
        : { ok: true, data: lists },
    );
    const state: PanelState = { courses: [linked], lists };
    const h = wired(sendMessage, state);
    state.listCreate = { name: "", error: null };
    root.append(renderCoursesView(state, h));
    (root.querySelector("wa-input") as HTMLInputElement).value = "Week 1";
    waButton(TEXT_LIST_EDIT[1]).click();
    await flush();
    expect(state.listCreate).toEqual({ name: "Week 1", error: "duplicate" });
    root.replaceChildren();
    root.append(renderCoursesView(state, h));
    expect(root.querySelector("section.list-edit")).not.toBeNull();
    expect(root.querySelector("wa-input")?.getAttribute("value")).toBe("Week 1");
    expect(textsOf(root, "p.error")).toEqual([TEXT_LIST_EDIT[4]]);
  });

  it("another refused save keeps the screen with the save-error line", async () => {
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> =>
      message.type === "panel:createList" ? { ok: false, error: "blank name", status: 422 } : { ok: true, data: lists },
    );
    const state: PanelState = { courses: [linked], lists };
    const h = wired(sendMessage, state);
    state.listCreate = { name: "", error: null };
    root.append(renderCoursesView(state, h));
    (root.querySelector("wa-input") as HTMLInputElement).value = "   ";
    waButton(TEXT_LIST_EDIT[1]).click();
    await flush();
    expect(state.listCreate).toEqual({ name: "", error: "save" });
    root.replaceChildren();
    root.append(renderCoursesView(state, h));
    expect(textsOf(root, "p.error")).toEqual([TEXT_LIST_EDIT[3]]);
  });

  it("Cancel returns to the Courses tab without a create call", () => {
    const sendMessage = vi.fn(async (): Promise<PanelReply> => ({ ok: true, data: lists }));
    const state: PanelState = { courses: [linked], lists };
    const h = wired(sendMessage, state);
    state.listCreate = { name: "", error: null };
    root.append(renderCoursesView(state, h));
    waButton(TEXT_LIST_EDIT[2]).click();
    expect(state.listCreate).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
    root.replaceChildren();
    root.append(renderCoursesView(state, h));
    expect(root.querySelector("section.courses-tab")).not.toBeNull();
  });
});

describe("courses tab sort", () => {
  const two: CourseSummary[] = [
    { ...course, id: 7, title: "Linear algebra", created_at: "2026-11-01T10:00:00Z" },
    { ...course, id: 8, title: "Zoology", created_at: "2026-02-01T10:00:00Z" },
  ];
  const titles = (root: HTMLElement) => Array.from(root.querySelectorAll(".course-card > span:first-child")).map((n) => n.textContent);

  it("offers name and added, and lists the courses by title when name is the sort", () => {
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesTab(handlers(), { courses: two, loadFailed: false, serverDown: false, onGenerate: vi.fn() }));
    const keys = Array.from(root.querySelectorAll<HTMLButtonElement>(".sort-control .sort-key")).map((b) => b.textContent);
    expect(keys).toEqual(["Name", "Added date"]);
    expect(titles(root)).toEqual(["Linear algebra", "Zoology"]);
  });

  it("reports the order toggle to onSort with the same key and the inverse order", () => {
    const onSort = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesTab(handlers(), { courses: two, loadFailed: false, serverDown: false, onGenerate: vi.fn(), onSort }));
    root.querySelector<HTMLButtonElement>(".sort-order")?.click();
    expect(onSort).toHaveBeenCalledWith("name", "inverse");
  });

  it("reports a click on the added key button to onSort with added", () => {
    const onSort = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesTab(handlers(), { courses: two, loadFailed: false, serverDown: false, onGenerate: vi.fn(), onSort }));
    root.querySelectorAll<HTMLButtonElement>(".sort-control .sort-key")[1]?.click();
    expect(onSort).toHaveBeenCalledWith("added", "direct");
  });

  it("sorts by the core created date when added is the sort, inverse when the order is inverse", () => {
    const root = document.createElement("div");
    document.body.append(root);
    root.append(renderCoursesTab(handlers(), { courses: two, loadFailed: false, serverDown: false, onGenerate: vi.fn(), sort: "added", order: "direct" }));
    expect(titles(root)).toEqual(["Zoology", "Linear algebra"]);
    const inverse = document.createElement("div");
    document.body.append(inverse);
    inverse.append(renderCoursesTab(handlers(), { courses: two, loadFailed: false, serverDown: false, onGenerate: vi.fn(), sort: "added", order: "inverse" }));
    expect(titles(inverse)).toEqual(["Linear algebra", "Zoology"]);
  });

  it("a redraw with the stored sort and order keeps them", () => {
    const props = { courses: two, loadFailed: false, serverDown: false, onGenerate: vi.fn(), sort: "added" as const, order: "inverse" as const };
    const first = document.createElement("div");
    document.body.append(first);
    first.append(renderCoursesTab(handlers(), props));
    const redraw = document.createElement("div");
    document.body.append(redraw);
    redraw.append(renderCoursesTab(handlers(), props));
    expect(titles(redraw)).toEqual(["Linear algebra", "Zoology"]);
    expect(redraw.querySelector('.sort-key[aria-pressed="true"]')?.textContent).toBe("Added date");
    expect(redraw.querySelector(".sort-order")?.getAttribute("data-order")).toBe("inverse");
  });
});
