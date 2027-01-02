import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPanel, type PanelHandlers } from "../src/sidepanel";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import { trackHandlers } from "../src/sidepanelTracks";
import type { TrackTreeInput } from "../src/trackTree";
import { fakePathHandlers } from "./helpers/pathHandlersFake";
const ONE_CONCEPT: TrackTreeInput[] = [{ id: 1, label: "Ownership", topic: "Memory", area: "Rust" }];
const session = { baseUrl: "http://localhost:8000", token: "t" };

/** Every panel handler as a spy; the track handlers are spread over these in setup. */
function panelHandlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
  return {
    onTab: vi.fn(),
    dailyApi: fakeDailyApi(),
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
    ...fakePathHandlers(),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    onRetry: vi.fn(async () => {}),
    onShowQueue: vi.fn(),
    onCloseQueue: vi.fn(),
    ...overrides,
  };
}

/**
 * A panel on the add-source screen of track 7, drawn into a root attached to the document. Each send
 * resolves; the pick returns no file; readSource returns one concept. The redraw is renderPanel with the
 * same state, so a handler's draw shows what the state holds.
 */
function setup(overrides: { send?: (message: PanelMessage) => Promise<unknown> } = {}) {
  const root = document.createElement("div");
  document.body.append(root);
  const send = vi.fn(overrides.send ?? (() => Promise.resolve({})));
  const readSource = vi.fn(() => Promise.resolve(ONE_CONCEPT));
  const state: PanelState = {
    session,
    status: { kind: "idle" },
    tab: "tracks",
    link: { serverUp: true } as PanelState["link"],
    trackGoalIds: { 7: 3 },
    trackScreen: { kind: "source-add", trackId: 7 },
  } as PanelState;
  let handlers: PanelHandlers = panelHandlers();
  const redraw = () => renderPanel(root, state, handlers);
  const track = trackHandlers({
    state,
    send: send as never,
    draw: redraw,
    openCourseGenerate: vi.fn(),
    readSource,
    pickFile: () => Promise.resolve(null),
  });
  handlers = panelHandlers(track);
  redraw();
  return { root, state, handlers, send, readSource, redraw, track, cleanup: () => root.remove() };
}

/** The button of root with the given class; fails the test when there is none. */
function button(root: HTMLElement, className: string): HTMLElement {
  const found = root.querySelector<HTMLElement>(`.${className}`);
  if (found === null) throw new Error(`no .${className} button`);
  return found;
}

/** The paste box textarea of root, or null when the box is closed. */
function pasteBox(root: HTMLElement): HTMLTextAreaElement | null {
  return root.querySelector<HTMLTextAreaElement>("textarea.paste-text-input");
}

/** Types text into the paste box as the user would: set the value, fire input. */
function type(root: HTMLElement, text: string): void {
  const box = pasteBox(root);
  if (box === null) throw new Error("paste box is closed");
  box.value = text;
  box.dispatchEvent(new Event("input"));
}

describe("add-source paste box keeps its draft across a redraw", () => {
  let panel: ReturnType<typeof setup>;
  beforeEach(() => {
    panel = setup();
  });
  afterEach(() => {
    panel.cleanup();
  });

  it("C1: the text typed in the open box is still there after a redraw with a changed state", () => {
    button(panel.root, "paste-text").click();
    type(panel.root, "first line\nsecond line");
    panel.state.link = { serverUp: false } as PanelState["link"];
    panel.redraw();
    expect(pasteBox(panel.root)?.value).toBe("first line\nsecond line");
  });

  it("C1: a panel root built fresh, with no kept DOM, still shows the stored draft", () => {
    button(panel.root, "paste-text").click();
    type(panel.root, "stored in state");
    const fresh = document.createElement("div");
    renderPanel(fresh, panel.state, panel.handlers);
    expect(pasteBox(fresh)?.value).toBe("stored in state");
  });

  it("C2: the focused paste box keeps its focus and caret after a redraw", () => {
    button(panel.root, "paste-text").click();
    type(panel.root, "hello world");
    const box = pasteBox(panel.root);
    box?.focus();
    box?.setSelectionRange(2, 5);
    panel.redraw();
    const after = pasteBox(panel.root);
    expect(document.activeElement).toBe(after);
    expect(after?.selectionStart).toBe(2);
    expect(after?.selectionEnd).toBe(5);
  });

  it("C2: a saved local model draw still restores the paste box focus and caret", () => {
    button(panel.root, "paste-text").click();
    type(panel.root, "saved draw");
    pasteBox(panel.root)?.focus();
    pasteBox(panel.root)?.setSelectionRange(1, 3);
    panel.state.localModel = { saved: true } as PanelState["localModel"];
    panel.redraw();
    expect(pasteBox(panel.root)?.value).toBe("saved draw");
    expect(document.activeElement).toBe(pasteBox(panel.root));
    expect(pasteBox(panel.root)?.selectionStart).toBe(1);
  });

  it("C3: Choose file keeps the box closed or open as today, and there is no use-course button", () => {
    button(panel.root, "choose-file").click();
    expect(pasteBox(panel.root)).toBeNull();
    expect(panel.root.querySelector(".use-course")).toBeNull();
    button(panel.root, "paste-text").click();
    type(panel.root, "kept");
    expect(pasteBox(panel.root)?.value).toBe("kept");
    button(panel.root, "choose-file").click();
    expect(pasteBox(panel.root)?.value).toBe("kept");
  });

  it("C3: a failed page read keeps the box and its text", async () => {
    panel.cleanup();
    panel = setup({
      send: (message) =>
        Promise.resolve(message.type === "panel:pagePick" ? { refusal: "pdf" } : {}),
    });
    button(panel.root, "paste-text").click();
    type(panel.root, "my draft");
    button(panel.root, "use-page").click();
    await vi.waitFor(() => expect(panel.root.querySelector(".status.error")).not.toBeNull());
    expect(pasteBox(panel.root)?.value).toBe("my draft");
  });

  it("C3: Use current page keeps the box closed or open as today", async () => {
    panel.cleanup();
    panel = setup({
      send: (message) =>
        Promise.resolve(message.type === "panel:pagePick" ? { refusal: "pdf" } : {}),
    });
    const refused = () =>
      vi.waitFor(() => expect(panel.root.querySelector(".status.error")).not.toBeNull());
    button(panel.root, "use-page").click();
    await refused();
    expect(pasteBox(panel.root)).toBeNull();
    button(panel.root, "paste-text").click();
    type(panel.root, "kept");
    button(panel.root, "use-page").click();
    await refused();
    expect(pasteBox(panel.root)?.value).toBe("kept");
  });

  it("C3: a read that fails keeps the text for the return from the confirm screen", async () => {
    panel.readSource.mockImplementation(() => Promise.reject(new Error("read failed")));
    button(panel.root, "paste-text").click();
    type(panel.root, "my draft");
    button(panel.root, "add-source").click();
    await vi.waitFor(() =>
      expect(panel.state.trackScreen).toMatchObject({ kind: "source-confirm", failed: true }),
    );
    panel.track.sourceConfirm?.onCancel();
    expect(pasteBox(panel.root)?.value).toBe("my draft");
  });

  it("C3: a blank Add source sends nothing and reads nothing", () => {
    button(panel.root, "paste-text").click();
    type(panel.root, "   ");
    button(panel.root, "add-source").click();
    expect(panel.readSource).not.toHaveBeenCalled();
    expect(panel.state.trackScreen).toEqual({ kind: "source-add", trackId: 7 });
  });

  it("C4: Cancel clears the draft, so reopening add-source finds the box closed", () => {
    button(panel.root, "paste-text").click();
    type(panel.root, "to be dropped");
    button(panel.root, "cancel").click();
    expect(panel.state.sourceAddDraft).toBeUndefined();
    panel.track.trackDetail?.onAddSource();
    expect(pasteBox(panel.root)).toBeNull();
  });

  it("C4: a successful read clears the draft; returning from the confirm screen finds the box closed", async () => {
    button(panel.root, "paste-text").click();
    type(panel.root, "a good source");
    button(panel.root, "add-source").click();
    await vi.waitFor(() => expect(panel.state.trackScreen?.kind).toBe("source-confirm"));
    expect(panel.state.sourceAddDraft).toBeUndefined();
    panel.track.sourceConfirm?.onCancel();
    expect(pasteBox(panel.root)).toBeNull();
    expect(panel.state.sourceAddDraft).toBeUndefined();
  });
});
