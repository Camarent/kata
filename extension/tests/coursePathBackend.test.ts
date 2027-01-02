import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import { createPathBackend } from "../src/backgroundBackendPath";
import { createPublishBackend } from "../src/backgroundBackendPublish";
import type { Backend } from "../src/backgroundBackendTypes";
import type { PathOut } from "../src/coreClientPath";
import { handlePanelMessage, isPanelMessage } from "../src/backgroundPanel";
import type { PanelMessage } from "../src/messages";
import type { ChromeLike } from "../src/messages";
import type { Schemas } from "../src/generated/coreApi";
import type { Session } from "../src/types";
import { coreReply, fakeCoreFetch, type CoreHandlers } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";
const SESSION: Session = { baseUrl: BASE };

const PATH: PathOut = {
  accepted: false,
  course_id: 7,
  goal_id: 9,
  lessons: [],
  next_lesson_id: null,
  open_url: null,
  publish_state: "draft",
  title: "Networks",
};

const CHECK: Schemas["CheckAnswerOut"] = {
  correct: true,
  path: PATH,
  right_index: 1,
  state: "known",
};

/** Runs one panel message through the path backend over a typed fake core; answers the reply and the core calls. */
async function panelCall(handlers: CoreHandlers, message: PanelMessage) {
  const fetchImpl = fakeCoreFetch(handlers);
  const client = new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
  const backend = createPathBackend({
    requireSession: async () => SESSION,
    clientFor: () => client,
  });
  // The path methods are a Pick of Backend; the panel router takes the full Backend (same cast as backgroundPanel.test.ts).
  const reply = await handlePanelMessage(backend as Backend, message);
  return {
    reply,
    calls: fetchImpl.calls.map((call) => ({
      method: call.method,
      path: call.url.pathname,
      body: call.body,
    })),
  };
}

describe("panel path messages reach their core route", () => {
  it("panel:planPath posts the goal's course route and answers the path", async () => {
    const { reply, calls } = await panelCall(
      { "POST /v1/tracks/{track_id}/goals/{goal_id}/course": () => PATH },
      { type: "panel:planPath", trackId: 5, goalId: 9 },
    );
    expect(calls).toEqual([{ method: "POST", path: "/v1/tracks/5/goals/9/course", body: undefined }]);
    expect(reply).toEqual({ ok: true, data: PATH });
  });

  it("panel:path gets the path of the course", async () => {
    const { reply, calls } = await panelCall({ "GET /v1/courses/{course_id}/path": () => PATH }, { type: "panel:path", courseId: 7 });
    expect(calls).toEqual([{ method: "GET", path: "/v1/courses/7/path", body: undefined }]);
    expect(reply).toEqual({ ok: true, data: PATH });
  });

  it("panel:saveOutline puts the outline as the body and answers the path", async () => {
    const outline = { lessons: [{ title: "Ports", concept_ids: [3] }] };
    const { reply, calls } = await panelCall(
      { "PUT /v1/courses/{course_id}/path/outline": () => PATH },
      { type: "panel:saveOutline", courseId: 7, input: outline },
    );
    expect(calls).toEqual([{ method: "PUT", path: "/v1/courses/7/path/outline", body: outline }]);
    expect(reply).toEqual({ ok: true, data: PATH });
  });

  it("panel:startPath posts the start route and answers the path", async () => {
    const { reply, calls } = await panelCall({ "POST /v1/courses/{course_id}/path/start": () => PATH }, { type: "panel:startPath", courseId: 7 });
    expect(calls).toEqual([{ method: "POST", path: "/v1/courses/7/path/start", body: undefined }]);
    expect(reply).toEqual({ ok: true, data: PATH });
  });

  it("panel:openLesson posts the lesson's open route and answers the path the core sends with 202", async () => {
    const { reply, calls } = await panelCall(
      {
        "POST /v1/courses/{course_id}/lessons/{lesson_id}/open": () =>
          coreReply("POST /v1/courses/{course_id}/lessons/{lesson_id}/open", PATH, { status: 202 }),
      },
      { type: "panel:openLesson", courseId: 7, lessonId: 3 },
    );
    expect(calls).toEqual([{ method: "POST", path: "/v1/courses/7/lessons/3/open", body: undefined }]);
    expect(reply).toEqual({ ok: true, data: PATH });
  });

  it("panel:answerCheck posts the answer as the body and answers the check with its path", async () => {
    const { reply, calls } = await panelCall(
      { "POST /v1/courses/{course_id}/lessons/{lesson_id}/check": () => CHECK },
      {
        type: "panel:answerCheck",
        courseId: 7,
        lessonId: 3,
        input: { question: 0, choice: 1 },
      },
    );
    expect(calls).toEqual([
      {
        method: "POST",
        path: "/v1/courses/7/lessons/3/check",
        body: { question: 0, choice: 1 },
      },
    ]);
    expect(reply).toEqual({ ok: true, data: CHECK });
  });
});

describe("panel path refusals", () => {
  it("planPath keeps the 409 status and its code for the panel, as createCourse does", async () => {
    const { reply } = await panelCall(
      {
        "POST /v1/tracks/{track_id}/goals/{goal_id}/course": () =>
          new Response(JSON.stringify({ detail: { code: "no_sources" } }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          }),
      },
      { type: "panel:planPath", trackId: 5, goalId: 9 },
    );
    expect(reply).toMatchObject({ ok: false, status: 409, code: "no_sources" });
  });
});

describe("course list carries the course kind", () => {
  /** One course of the list as the core sends it; the test overrides the fields it checks. */
  function courseOut(overrides: Partial<Schemas["CourseOut"]>): Schemas["CourseOut"] {
    return {
      id: 7,
      title: "Networks",
      version: 1,
      kind: "path",
      status: "ready",
      publish_state: "draft",
      error: null,
      open_url: null,
      created_at: "2027-01-01T00:00:00Z",
      updated_at: "2027-01-01T00:00:00Z",
      concept_ids: [],
      ...overrides,
    };
  }

  /** The panel's course list over a fake core that lists one course. */
  async function listedCourse(course: Schemas["CourseOut"]) {
    const fetchImpl = fakeCoreFetch({
      "GET /v1/courses": () => ({
        items: [course],
        limit: 20,
        next_before_id: null,
        total: 1,
      }),
    });
    const client = new CoreClient({
      baseUrl: BASE,
      auth: { accessToken: async () => "t", refresh: async () => null },
      timeoutMs: 1000,
      fetchImpl,
    });
    const backend = createPublishBackend({
      api: {} as ChromeLike,
      requireSession: async () => SESSION,
      clientFor: () => client,
    });
    const reply = await handlePanelMessage(backend as Backend, {
      type: "panel:courses",
    });
    return reply;
  }

  it("lists a path course in publish state draft as ready, with kind path", async () => {
    const reply = await listedCourse(courseOut({ publish_state: "draft", status: "ready" }));
    expect(reply).toMatchObject({
      ok: true,
      data: { items: [{ id: 7, kind: "path", state: "ready" }] },
    });
  });

  it.each([
    ["queued", "running"],
    ["building", "running"],
  ])("lists a path course in publish state %s as %s, so its Goals row can open it while the site builds", async (publishState, state) => {
    const reply = await listedCourse(courseOut({ publish_state: publishState, status: "ready" }));
    expect(reply).toMatchObject({
      ok: true,
      data: { items: [{ id: 7, kind: "path", state }] },
    });
  });
});

describe("path course removal", () => {
  it("panel:deleteCourse removes a path course whose goal is gone: DELETE on its course route, answered ok", async () => {
    // A path whose track was deleted keeps its course; the course delete route does not need the goal.
    const fetchImpl = fakeCoreFetch({ "DELETE /v1/courses/{course_id}": () => undefined });
    const client = new CoreClient({
      baseUrl: BASE,
      auth: { accessToken: async () => "t", refresh: async () => null },
      timeoutMs: 1000,
      fetchImpl,
    });
    const backend = createPublishBackend({
      api: {} as ChromeLike,
      requireSession: async () => SESSION,
      clientFor: () => client,
    });
    const reply = await handlePanelMessage(backend as Backend, { type: "panel:deleteCourse", courseId: PATH.course_id });
    expect(reply.ok).toBe(true);
    expect(fetchImpl.calls.map((call) => `${call.method} ${call.url.pathname}`)).toEqual([`DELETE /v1/courses/${PATH.course_id}`]);
  });
});

describe("path messages are panel messages", () => {
  it("isPanelMessage accepts each path message, so the panel router sends it to its handler", () => {
    const messages: PanelMessage[] = [
      { type: "panel:planPath", trackId: 5, goalId: 9 },
      { type: "panel:path", courseId: 7 },
      {
        type: "panel:saveOutline",
        courseId: 7,
        input: { lessons: [{ title: "Ports", concept_ids: [3] }] },
      },
      { type: "panel:startPath", courseId: 7 },
      { type: "panel:openLesson", courseId: 7, lessonId: 3 },
      {
        type: "panel:answerCheck",
        courseId: 7,
        lessonId: 3,
        input: { question: 0, choice: 1 },
      },
    ];
    for (const message of messages) expect(isPanelMessage(message)).toBe(true);
  });
});
