// @ts-nocheck
import { h } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers } from "../src/sidepanel";
import type { PanelState } from "../src/sidepanelState";
import { mountPreact } from "../src/ui/jsx/mount";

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
      get selectionStart(): number | null {
        return this.inner().selectionStart;
      }
      setSelectionRange(start: number, end: number): void {
        this.inner().setSelectionRange(start, end);
      }
      focus(): void {
        this.inner().focus();
      }
    },
  );
}

const session = { baseUrl: "http://localhost:8000", token: "t" };

/** Every panel handler as a spy. */
function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
  return {
    onTab: vi.fn(),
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
    onDeleteCourse: vi.fn(async () => {}),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    ...overrides,
  };
}

const localModel = {
  settings: { host: "127.0.0.1", port: 11434, models: {} },
  probe: null,
};

const modelsState = (): PanelState => ({
  session,
  status: { kind: "idle" },
  tab: "settings",
  settingsPage: "models",
  localModel,
});

const localModelHandlers = (): PanelHandlers =>
  handlers({
    localModel: {
      onSave: vi.fn(async () => {}),
      onCheck: vi.fn(async () => {}),
    },
  });

const sourceAddHandlers = (): PanelHandlers =>
  handlers({
    sourceAdd: {
      onPasteText: vi.fn(),
      onChooseFile: vi.fn(),
      onUsePage: vi.fn(),
      onUseCourse: vi.fn(),
      onDraftInput: vi.fn(),
      onAddSource: vi.fn(),
      onCancel: vi.fn(),
    },
  });

const sourceAddState = (trackId: number): PanelState => ({
  session,
  status: { kind: "idle" },
  tab: "tracks",
  link: { serverUp: true },
  trackScreen: { kind: "source-add", trackId },
  sourceAddDraft: "",
});

describe("panel draw keeps unchanged nodes and Preact hosts", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("keeps the local model form host node, typed value, focus and caret across a redraw", () => {
    const state = modelsState();
    renderPanel(root, state, localModelHandlers());
    const input = root.querySelector<HTMLInputElement>("input[aria-label='Host']");
    if (input === null) throw new Error("host input missing");
    const host = input.closest("section.local-model-settings")?.parentElement;
    input.focus();
    input.value = "10.0.0.5";
    input.setSelectionRange(2, 2);

    renderPanel(root, { ...state, status: { kind: "scanning" } }, localModelHandlers());

    const again = root.querySelector<HTMLInputElement>("input[aria-label='Host']");
    expect(again).toBe(input);
    expect(again?.value).toBe("10.0.0.5");
    expect(again).toBe(document.activeElement);
    expect(again?.selectionStart).toBe(2);
    expect(again?.closest("section.local-model-settings")?.parentElement).toBe(host);
  });

  it("makes a new host for each mount outside a draw scope", () => {
    const Comp = () => h("p", null, "x");
    const first = mountPreact(Comp, {});
    const second = mountPreact(Comp, {});
    expect(second).not.toBe(first);
  });

  it("drops the kept hosts when the track changes, so none of the old track's typed text shows", () => {
    const state = sourceAddState(1);
    renderPanel(root, state, sourceAddHandlers());
    const box = root.querySelector<HTMLTextAreaElement>("textarea.paste-text-input");
    if (box === null) throw new Error("paste box missing");
    box.value = "typed on track 1";

    state.trackScreen = { kind: "source-add", trackId: 2 };
    renderPanel(root, state, sourceAddHandlers());

    const again = root.querySelector<HTMLTextAreaElement>("textarea.paste-text-input");
    if (again === null) throw new Error("paste box missing after redraw");
    expect(again).not.toBe(box);
    expect(again.value).toBe("");
  });

  it("keeps the sign-in URL field's text, focus, caret and node across a redraw with a changed link", () => {
    const state: PanelState = {
      session: null,
      status: { kind: "idle" },
      link: { serverUp: true },
    };
    renderPanel(root, state, handlers());
    const server = root.querySelector<HTMLInputElement>('wa-input[name="baseUrl"]');
    if (server === null) throw new Error("base URL input missing");
    server.focus();
    server.value = "https://typed.example";
    server.setSelectionRange(20, 20);

    renderPanel(root, { ...state, link: { serverUp: false } }, handlers());

    const again = root.querySelector<HTMLInputElement>('wa-input[name="baseUrl"]');
    expect(again).toBe(server);
    expect(again?.value).toBe("https://typed.example");
    expect(again?.querySelector("input")).toBe(document.activeElement);
    expect(again?.selectionStart).toBe(20);
  });

  it("keeps the source-add textarea's text, focus, caret and node across a redraw with a changed link", () => {
    const state = sourceAddState(1);
    renderPanel(root, state, sourceAddHandlers());
    const box = root.querySelector<HTMLTextAreaElement>("textarea.paste-text-input");
    if (box === null) throw new Error("paste box missing");
    box.focus();
    box.value = "draft text";
    box.setSelectionRange(3, 3);

    renderPanel(root, { ...state, link: { serverUp: false } }, sourceAddHandlers());

    const again = root.querySelector<HTMLTextAreaElement>("textarea.paste-text-input");
    expect(again).toBe(box);
    expect(again?.value).toBe("draft text");
    expect(again).toBe(document.activeElement);
    expect(again?.selectionStart).toBe(3);
  });

  it("keeps the document scroll position and the focused field on a redraw", () => {
    const state = modelsState();
    renderPanel(root, state, localModelHandlers());
    const input = root.querySelector<HTMLInputElement>("input[aria-label='Host']");
    if (input === null) throw new Error("host input missing");
    input.focus();
    const scroller = document.scrollingElement ?? document.documentElement;
    if (scroller === null || scroller === undefined) throw new Error("no scrolling element");
    scroller.scrollTop = 37;
    // jsdom has no layout, so scrollTop alone never moves here. A browser loses the position when a node
    // that stays on screen is taken out and put back, so record those removals too.
    const changes = new MutationObserver(() => {});
    changes.observe(root, { childList: true });

    renderPanel(root, { ...state, status: { kind: "scanning" } }, localModelHandlers());

    const removed = changes.takeRecords().flatMap((record) => Array.from(record.removedNodes));
    changes.disconnect();
    expect(removed.filter((node) => node.parentNode === root)).toEqual([]);
    expect(scroller.scrollTop).toBe(37);
    // A redraw that detaches and re-appends the panel nodes drops the focus; keeping it proves the nodes stayed in place.
    expect(document.activeElement).toBe(input);
  });
});
