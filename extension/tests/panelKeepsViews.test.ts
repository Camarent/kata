// @ts-nocheck -- reason: panel state fixtures are partial objects, as in the sibling panelKeepsTyping test
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers } from "../src/sidepanel";
import type { PanelState } from "../src/sidepanelState";

// jsdom does not load Web Awesome, so wa-input stays an unknown element: it cannot take focus and has no
// caret. Stand-in for wa-input: value, focus and caret delegate to an inner input, as the real control does.
if (!customElements.get("wa-input")) {
  customElements.define(
    "wa-input",
    class extends HTMLElement {
      private field: HTMLInputElement | null = null;
      private inner(): HTMLInputElement {
        if (this.field === null) {
          this.field = document.createElement("input");
          this.append(this.field);
        }
        return this.field;
      }
      get value(): string {
        return this.inner().value;
      }
      set value(text: string) {
        this.inner().value = text;
      }
      focus(): void {
        this.inner().focus();
      }
    },
  );
}

const session = { baseUrl: "http://localhost:8000", token: "t" };
const link = { serverUp: true };

/** Every panel handler the views under test call, as a spy. */
function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
  return {
    onTab: vi.fn(),
    onScan: vi.fn(async () => {}),
    onReportWrong: vi.fn(async () => ({})),
    onSortCourses: vi.fn(),
    onSortTracks: vi.fn(),
    onGenerate: vi.fn(),
    onOpenGenerate: vi.fn(),
    onNewList: vi.fn(),
    onCreateList: vi.fn(),
    onCloseListCreate: vi.fn(),
    onSetConcept: vi.fn(async () => {}),
    onReview: vi.fn(async () => {}),
    onCloseReview: vi.fn(),
    onReviewSort: vi.fn(),
    onReviewQuiz: vi.fn(),
    trackCreate: { onCreate: vi.fn(), onCancel: vi.fn() },
    ...overrides,
  };
}

const GRAPH_PAGE = {
  page_key: "p",
  concepts: [{ id: 7, name: "Pregel", trust: "high" }],
  contexts: [],
  points: [],
  mentions: [],
};

const GRAPH_TOPICS = [
  { id: 2, name: "Topic", concepts: [{ id: 7, name: "Pregel" }], children: [] },
];

const scanState = (): PanelState => ({
  session,
  link,
  status: { kind: "idle" },
  tab: "scan",
  graph: GRAPH_PAGE,
  graphTopics: GRAPH_TOPICS,
});

const LISTS = [
  { id: 1, name: "Reading" },
  { id: 2, name: "Writing" },
];

const createTrackState = (): PanelState => ({
  session,
  link,
  status: { kind: "idle" },
  tab: "tracks",
  trackScreen: { kind: "create" },
});

const courseGenerateState = (): PanelState => ({
  session,
  link,
  status: { kind: "idle" },
  tab: "courses",
  courseGenerate: true,
  lists: LISTS,
});

const listCreateState = (): PanelState => ({
  session,
  link,
  status: { kind: "idle" },
  tab: "courses",
  listCreate: { name: "", error: null },
});

const reviewState = (): PanelState => ({
  session,
  link,
  status: { kind: "idle" },
  tab: "review",
  review: [
    { conceptId: 1, label: "Alpha", state: null, evidence: "", area: "Area A" },
    { conceptId: 2, label: "Beta", state: null, evidence: "", area: "Area B" },
  ],
});

describe("panel views keep their nodes, typed text and focus across redraws", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("keeps the report-wrong note field, its typed text and focus across a scan progress redraw", async () => {
    const state = scanState();
    renderPanel(root, state, handlers());
    // A concept row shows its More disclosure, and Report wrong, only once the row is expanded.
    const toggle = root.querySelector<HTMLButtonElement>("button.graph-toggle");
    if (toggle === null) throw new Error("concept row toggle missing");
    toggle.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const button = root.querySelector<HTMLButtonElement>(
      "button.report-wrong-button",
    );
    if (button === null) throw new Error("report wrong button missing");
    button.click();
    // Preact renders the opened note field after a tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const note = root.querySelector<HTMLInputElement>(
      "input.report-wrong-note",
    );
    if (note === null)
      throw new Error("report note missing after the button press");
    note.focus();
    note.value = "typo in the name";
    note.dispatchEvent(new Event("input"));
    note.setSelectionRange(4, 4);

    renderPanel(
      root,
      {
        ...state,
        status: { kind: "scanning" },
        scan: { running: true, chunks: [{ chunkId: 0, state: "done" }] },
      },
      handlers(),
    );

    const again = root.querySelector<HTMLInputElement>(
      "input.report-wrong-note",
    );
    expect(again).toBe(note);
    expect(again?.value).toBe("typo in the name");
    expect(again).toBe(document.activeElement);
    expect(again?.selectionStart).toBe(4);
  });

  it("keeps the track create name field's typed text and focus across a redraw", () => {
    const state = createTrackState();
    renderPanel(root, state, handlers());
    const name = root.querySelector<HTMLInputElement>(
      "form.track-create input[name='name']",
    );
    if (name === null) throw new Error("track name field missing");
    name.focus();
    name.value = "Rust";

    renderPanel(root, { ...state, link: { serverUp: false } }, handlers());

    const again = root.querySelector<HTMLInputElement>(
      "form.track-create input[name='name']",
    );
    expect(again).toBe(name);
    expect(again?.value).toBe("Rust");
    expect(again).toBe(document.activeElement);
  });

  it("keeps the track create time budget's typed text and focus across a redraw", () => {
    const state = createTrackState();
    renderPanel(root, state, handlers());
    const minutes = root.querySelector<HTMLInputElement>(
      "form.track-create input[name='minutes']",
    );
    if (minutes === null) throw new Error("time budget field missing");
    minutes.focus();
    minutes.value = "45";

    renderPanel(root, { ...state, link: { serverUp: false } }, handlers());

    const again = root.querySelector<HTMLInputElement>(
      "form.track-create input[name='minutes']",
    );
    expect(again).toBe(minutes);
    expect(again?.value).toBe("45");
    expect(again).toBe(document.activeElement);
  });

  it("keeps the course generate list select's chosen option and focus across a redraw", () => {
    const state = courseGenerateState();
    renderPanel(root, state, handlers());
    const select = root.querySelector<HTMLSelectElement>(
      "form.course-generate select[name='list']",
    );
    if (select === null) throw new Error("list select missing");
    select.focus();
    select.value = "2";

    renderPanel(root, { ...state, link: { serverUp: false } }, handlers());

    const again = root.querySelector<HTMLSelectElement>(
      "form.course-generate select[name='list']",
    );
    expect(again).toBe(select);
    expect(again?.value).toBe("2");
    expect(again).toBe(document.activeElement);
  });

  it("keeps the list name field's typed name and node across a redraw", () => {
    const state = listCreateState();
    renderPanel(root, state, handlers());
    const field = root.querySelector<HTMLElement & { value: string }>(
      "wa-input.name-input",
    );
    if (field === null) throw new Error("list name field missing");
    field.focus();
    field.value = "Reading";
    // Typing fires the input event the real wa-input emits.
    field.dispatchEvent(new Event("input"));

    renderPanel(root, { ...state, link: { serverUp: false } }, handlers());

    const again = root.querySelector<HTMLElement & { value: string }>(
      "wa-input.name-input",
    );
    expect(again).toBe(field);
    expect(again?.value).toBe("Reading");
    expect(again?.querySelector("input")).toBe(document.activeElement);
  });

  it("keeps the review tree's open area section open and the same node across a redraw", () => {
    const state = reviewState();
    renderPanel(root, state, handlers());
    const section = root.querySelector<HTMLDetailsElement>("details");
    if (section === null) throw new Error("review area section missing");
    section.open = true;
    section.dispatchEvent(new Event("toggle"));

    renderPanel(root, { ...state, link: { serverUp: false } }, handlers());

    const again = root.querySelector<HTMLDetailsElement>("details");
    expect(again).toBe(section);
    expect(again?.open).toBe(true);
  });
});
