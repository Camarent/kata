import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelMessage } from "../src/messages";
import type { PanelState, TrackScreen } from "../src/sidepanelState";
import { trackHandlers } from "../src/sidepanelTracks";
import type { TrackTreeInput } from "../src/trackTree";
import { renderSourceConfirm, type SourceConfirmHandlers } from "../src/ui/panel/sourceConfirm";
import { TEXT_SOURCE_CONFIRM_TREE } from "../src/ui/strings";

const [, , , ADD, , FAILED, ADD_FAILED] = TEXT_SOURCE_CONFIRM_TREE;
const rows: TrackTreeInput[] = [
  { id: 1, label: "Ownership", topic: "Memory", area: "Rust" },
  { id: 2, label: "Goroutines", topic: "Concurrency", area: "Go" },
];

/**
 * Track handlers on a fake state with an open add-source screen. Each addGoalSource send takes the next
 * entry of addReplies: false refuses it, anything else (or none left) accepts it.
 */
function setup(readSource: () => Promise<readonly TrackTreeInput[]>, addReplies: readonly boolean[]) {
  const replies = [...addReplies];
  const send = vi.fn((message: PanelMessage) => {
    if (message.type === "panel:addGoalSource") {
      return replies.shift() === false ? Promise.reject(new Error("gone")) : Promise.resolve({});
    }
    return Promise.resolve(message.type === "panel:goalSources" ? [] : {});
  });
  const state = {
    session: null,
    rows: [],
    status: { kind: "idle" },
    knownBlocks: new Set(),
    trackGoalIds: { 1: 7 },
    trackScreen: { kind: "source-add", trackId: 1 },
  } as unknown as PanelState;
  const handlers = trackHandlers({
    state,
    send: send as never,
    draw: vi.fn(),
    openCourseGenerate: vi.fn(),
    readSource,
    pickFile: () => Promise.resolve(null),
  });
  const added = () => send.mock.calls.filter(([m]) => m.type === "panel:addGoalSource");
  return { state, handlers, added };
}

/** The confirm screen the state holds; fails the test when another screen is open. */
function confirmScreen(state: PanelState): Extract<TrackScreen, { kind: "source-confirm" }> {
  if (state.trackScreen?.kind !== "source-confirm") throw new Error("no source-confirm screen");
  return state.trackScreen;
}

/** Button with the given visible text inside root; fails the test when there is none. */
function buttonNamed(root: HTMLElement, text: string): HTMLElement {
  const found = [...root.querySelectorAll<HTMLElement>("button, wa-button")].find((b) => b.textContent === text);
  if (found === undefined) throw new Error(`no button "${text}"`);
  return found;
}

/** Text of every element of root matching the selector, in document order. */
function textsOf(root: HTMLElement, selector: string): (string | null)[] {
  return [...root.querySelectorAll(selector)].map((node) => node.textContent);
}

describe("add-source failure on the confirm screen", () => {
  let root: HTMLElement;
  const confirmHandlers = (): SourceConfirmHandlers => ({
    onRemove: vi.fn(),
    onAddToTrack: vi.fn(),
    onCancel: vi.fn(),
  });

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
  });

  afterEach(() => {
    root.remove();
  });

  it("a refused add keeps the pruned tree, leaves Add to track enabled and says adding failed", async () => {
    const { state, handlers } = setup(() => Promise.resolve(rows), [false]);
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onRemove({ level: "area", area: "Go" });
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(confirmScreen(state).addFailed).toBe(true));

    const screen = confirmScreen(state);
    root.append(
      renderSourceConfirm(
        { tree: screen.tree, failed: screen.failed, reason: screen.reason, addFailed: screen.addFailed },
        confirmHandlers(),
      ),
    );
    expect(textsOf(root, ".area > .label")).toEqual(["Rust"]);
    expect(root.textContent).toContain(ADD_FAILED);
    expect(root.textContent).not.toContain(FAILED);
    expect(buttonNamed(root, ADD).hasAttribute("disabled")).toBe(false);
  });

  it("a second Add to track after a refused add sends again, and success leaves the confirm screen", async () => {
    const { state, handlers, added } = setup(() => Promise.resolve(rows), [false, true]);
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(confirmScreen(state).addFailed).toBe(true));

    handlers.sourceConfirm?.onAddToTrack();
    await vi.waitFor(() => expect(state.trackScreen?.kind).not.toBe("source-confirm"));
    expect(added()).toHaveLength(2);
    expect(state.lastJob).toEqual({ kind: "quiz-source", outcome: "done" });
  });

  it("a failed read still shows Could not read this source and disables Add to track", async () => {
    const { state, handlers, added } = setup(() => Promise.reject(new Error("no")), []);
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(confirmScreen(state).failed).toBe(true));

    const screen = confirmScreen(state);
    root.append(
      renderSourceConfirm(
        { tree: screen.tree, failed: screen.failed, reason: screen.reason, addFailed: screen.addFailed },
        confirmHandlers(),
      ),
    );
    expect(root.textContent).toContain(FAILED);
    expect(root.textContent).not.toContain(ADD_FAILED);
    expect(buttonNamed(root, ADD).hasAttribute("disabled")).toBe(true);
    expect(added()).toHaveLength(0);
  });

  it("a refused add after Remove during the send still shows adding failed and clears the status", async () => {
    const { state, handlers } = setup(() => Promise.resolve(rows), [false]);
    handlers.sourceAdd?.onAddSource("my notes");
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    handlers.sourceConfirm?.onAddToTrack();
    handlers.sourceConfirm?.onRemove({ level: "area", area: "Go" });
    await vi.waitFor(() => expect(confirmScreen(state).addFailed).toBe(true));

    expect(state.sourceAddStatus).toBeUndefined();
    expect(confirmScreen(state).tree.map((area) => area.area)).toEqual(["Rust"]);
  });
});
