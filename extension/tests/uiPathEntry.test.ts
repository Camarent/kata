// @ts-nocheck -- renderTracksView reads only the trackDetail key of PanelHandlers; the fakes pass that key alone (as trackDelete.test.ts does).
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PanelMessage } from "../src/messages";
import { panelSend } from "../src/panelSend";
import type { PanelChromeLike } from "../src/sidepanelBoot";
import type { PanelState } from "../src/sidepanelState";
import { pathHandlers } from "../src/sidepanelPath";
import { trackHandlers } from "../src/sidepanelTracks";
import { renderTracksView } from "../src/trackViews";
import { COURSE_GENERATE_TEXT } from "../src/ui/strings";
import { userMessage } from "../src/ui/userMessage";

/** A reply the fake core gives one panel message: ok with data, or a refusal with its status and code. */
type Reply =
  | { ok: true; data?: unknown }
  | { ok: false; error: string; status?: number; code?: string };

const TRACK_ID = 7;
const GOAL_ID = 3;
const COURSE_ID = 5;
const PATH = { course_id: COURSE_ID, lessons: [] };

/** The track detail view of a ready track: only the fields the detail draws. */
const DETAIL_VIEW = {
  name: "Rust",
  goal: "Ownership",
  deadline: "",
  progress: "",
  progressPercent: 0,
  velocity: "",
  dropReason: null,
  finishEarly: false,
  tooSlow: false,
  sources: [],
};

const refusal = (status: number, code: string): Reply => ({
  ok: false,
  error: `core refused ${code}`,
  status,
  code,
});

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

/**
 * A panel on the track detail of TRACK_ID. Generate course goes through the real path handler, the fake core
 * answers each message type from `replies` (an unlisted type answers ok), and every sent message is recorded.
 */
function detailPanel(
  replies: Partial<Record<PanelMessage["type"], Reply>>,
  options: { hasGoal?: boolean; serverUp?: boolean } = {},
) {
  const sent: PanelMessage[] = [];
  const sendMessage = vi.fn((message: PanelMessage) => {
    sent.push(message);
    return Promise.resolve(replies[message.type] ?? { ok: true });
  });
  const api = { runtime: { sendMessage } } as unknown as PanelChromeLike;
  const state = {
    session: null,
    status: { kind: "idle" },
    tab: "tracks",
    trackScreen: { kind: "detail", trackId: TRACK_ID },
    trackGoalIds: options.hasGoal === false ? {} : { [TRACK_ID]: GOAL_ID },
    trackViews: { [TRACK_ID]: DETAIL_VIEW },
    link: { serverUp: options.serverUp ?? true, unsynced: 0 },
  } as unknown as PanelState;
  const draw = vi.fn();
  const paths = pathHandlers({ api, state, draw });
  const handlers = trackHandlers({
    state,
    send: <T>(message: PanelMessage) => panelSend<T>(api, message),
    draw,
    onPlanPath: (trackId, goalId) => paths.onPlanPath(trackId, goalId),
  });
  return { sent, state, draw, handlers };
}

/** Renders the Goals tab's track screen into the document; removed after the test. */
function renderDetail(state: PanelState, handlers: ReturnType<typeof trackHandlers>): HTMLElement {
  const element = renderTracksView(state, { trackDetail: handlers.trackDetail });
  document.body.appendChild(element);
  cleanups.push(() => element.remove());
  return element;
}

describe("track detail Generate course plans the goal's path", () => {
  it("planning the goal's path opens its outline on the Goals tab", async () => {
    const { state, handlers, sent } = detailPanel({ "panel:planPath": { ok: true, data: PATH } });
    handlers.trackDetail.onGenerateCourse();
    await vi.waitFor(() => expect(state.coursePath?.courseId).toBe(COURSE_ID));
    expect(sent).toEqual([{ type: "panel:planPath", trackId: TRACK_ID, goalId: GOAL_ID }]);
    expect(state.trackScreen).toBeNull();
    expect(state.tab).toBe("tracks");
  });

  it("a second press opens the same path", async () => {
    const { state, handlers, sent } = detailPanel({ "panel:planPath": { ok: true, data: PATH } });
    handlers.trackDetail.onGenerateCourse();
    await vi.waitFor(() => expect(state.coursePath?.courseId).toBe(COURSE_ID));
    state.trackScreen = { kind: "detail", trackId: TRACK_ID };
    handlers.trackDetail.onGenerateCourse();
    await vi.waitFor(() => expect(state.trackScreen).toBeNull());
    expect(sent.map((message) => message.type)).toEqual(["panel:planPath", "panel:planPath"]);
    expect(state.coursePath?.courseId).toBe(COURSE_ID);
  });

  it("the button keeps its text and is off without a goal", () => {
    const { state, handlers } = detailPanel({}, { hasGoal: false });
    const button = renderDetail(state, handlers).querySelector<HTMLButtonElement>(".generate-course");
    expect(button?.textContent).toContain("Generate course");
    expect(button?.disabled).toBe(true);
  });

  it("the button is on with a goal", () => {
    const { state, handlers } = detailPanel({});
    const button = renderDetail(state, handlers).querySelector<HTMLButtonElement>(".generate-course");
    expect(button?.disabled).toBe(false);
  });
});

describe("a refused Generate course stays on the track detail", () => {
  it.each([
    ["no_sources", 409, /Add a source to the track first/],
    ["nothing_to_study", 422, /nothing to study/],
    ["course_limit", 409, /Delete a course to add another/],
    ["course_name_taken", 409, /Delete it or rename the goal/],
  ])("%s shows its plain line on the detail", async (code, status, text) => {
    const { state, handlers, draw } = detailPanel({ "panel:planPath": refusal(status, code) });
    handlers.trackDetail.onGenerateCourse();
    await vi.waitFor(() => expect(state.trackPathNotice).toBeDefined());
    expect(state.trackScreen).toEqual({ kind: "detail", trackId: TRACK_ID });
    expect(state.coursePath).toBeUndefined();
    expect(draw).toHaveBeenCalled();
    const line = renderDetail(state, handlers).querySelector(".generate-notice");
    expect(line?.textContent).toMatch(text);
  });
});

describe("Generate course with the core down", () => {
  it("with serverDown it sends no planPath and shows the server-down line", () => {
    const { sent, state, handlers } = detailPanel({}, { serverUp: false });
    handlers.trackDetail.onGenerateCourse();
    expect(sent).toEqual([]);
    const element = renderDetail(state, handlers);
    expect(element.querySelector(".generate-server-down")?.textContent).toBe(COURSE_GENERATE_TEXT.serverDown);
    expect(element.querySelector<HTMLButtonElement>(".generate-course")?.disabled).toBe(true);
  });

  it("a planPath that fails because the core went away shows its message on the detail", async () => {
    const { state, handlers } = detailPanel({
      "panel:planPath": { ok: false, error: "core is unreachable" },
    });
    handlers.trackDetail.onGenerateCourse();
    await vi.waitFor(() => expect(state.trackPathNotice).toBeDefined());
    expect(state.trackScreen).toEqual({ kind: "detail", trackId: TRACK_ID });
    expect(state.trackPathNotice?.text).toBe(userMessage(new Error("core is unreachable")));
    const line = renderDetail(state, handlers).querySelector(".generate-notice");
    expect(line?.textContent).toBe(state.trackPathNotice?.text);
  });
});

describe("Generate course sends only the plan message", () => {
  it("the press sends panel:planPath and no page or source text", async () => {
    const { sent, state, handlers } = detailPanel({ "panel:planPath": { ok: true, data: PATH } });
    handlers.trackDetail.onGenerateCourse();
    await vi.waitFor(() => expect(state.coursePath?.courseId).toBe(COURSE_ID));
    expect(sent.map((message) => message.type)).toEqual(["panel:planPath"]);
    expect(JSON.stringify(sent)).not.toMatch(/url|body|text|source/i);
  });
});
