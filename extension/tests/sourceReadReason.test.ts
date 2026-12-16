import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreHttpError } from "../src/coreClientErrors";
import type { PanelMessage } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import { trackHandlers } from "../src/sidepanelTracks";
import { renderSourceConfirm } from "../src/ui/panel/sourceConfirm";
import { failureMessage } from "../src/ui/failureMessages";
import { userMessage } from "../src/ui/userMessage";

/** Track handlers on a fake state with an open add-source screen; the read rejects with `err`. */
function submitWithReadError(err: unknown) {
  const send = vi.fn((_message: PanelMessage) => Promise.resolve({}));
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
    readSource: () => Promise.reject(err),
    pickFile: () => Promise.resolve(null),
  });
  handlers.sourceAdd?.onAddSource("Some pasted text.");
  return state;
}

describe("source read failure reason on the confirm screen", () => {
  let root: HTMLElement;

  beforeEach(() => {
    root = document.createElement("main");
    document.body.append(root);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    root.remove();
    vi.restoreAllMocks();
  });

  it("a read refused with code parse_error shows the parse_error copy of failureMessage", async () => {
    const state = submitWithReadError(new CoreHttpError(422, "parse_error"));
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    expect(state.trackScreen).toMatchObject({
      kind: "source-confirm",
      failed: true,
      reason: failureMessage("parse_error").message,
    });
    expect(state.lastJob).toEqual({ kind: "quiz-source", outcome: "failed" });
  });

  it("a read refused with no code shows the userMessage result", async () => {
    const err = new CoreHttpError(502);
    const state = submitWithReadError(err);
    await vi.waitFor(() => expect(state.trackScreen?.kind).toBe("source-confirm"));
    expect(state.trackScreen).toMatchObject({ failed: true, reason: userMessage(err) });
  });

  it("a reason holding <b> renders as plain characters, not markup", () => {
    root.append(renderSourceConfirm({ tree: [], failed: true, reason: "<b>Not read</b>" }, {
      onRemove: vi.fn(),
      onAddToTrack: vi.fn(),
      onCancel: vi.fn(),
    }));
    const reason = root.querySelector("p.status.reason");
    expect(reason?.textContent).toBe("<b>Not read</b>");
    expect(root.querySelector("b")).toBeNull();
  });
});
