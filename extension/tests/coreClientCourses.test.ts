import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import { CoreConflictError } from "../src/coreClientErrors";
import { createCourse, deleteCourse, getProgress, putProgress, regeneratePreview } from "../src/coreClientCourses";
import type { Schemas } from "../src/generated/coreApi";
import { coreReply, fakeCoreFetch, type CoreHandlers } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

/** A real CoreClient over the typed fake core fetch; the handlers answer its routes. */
function clientWith(handlers: CoreHandlers) {
  const fetchImpl = fakeCoreFetch(handlers);
  const client = new CoreClient({
    baseUrl: BASE,
    auth: { accessToken: async () => "t", refresh: async () => null },
    timeoutMs: 1000,
    fetchImpl,
  });
  return { client, fetch: fetchImpl };
}

const course: Schemas["CourseOut"] = {
  concept_ids: [1, 2],
  created_at: "2026-01-01T00:00:00Z",
  error: null,
  id: 7,
  open_url: null,
  publish_state: "draft",
  status: "queued",
  title: "Algebra",
  updated_at: "2026-01-01T00:00:00Z",
  version: 1,
};

const accepted: Schemas["CourseAcceptedOut"] = { ...course, job_id: 42 };

const doc = { items: { "1": { state: "known" } } };

describe("coreClientCourses typed calls", () => {
  it("createCourse posts the title and returns the 202 accepted course", async () => {
    const { client, fetch } = clientWith({
      "POST /v1/courses": () => coreReply("POST /v1/courses", accepted, { status: 202 }),
    });
    const res = await createCourse(client, "Algebra");
    expect(res.job_id).toBe(42);
    expect(res.id).toBe(7);
    expect(fetch.calls).toHaveLength(1);
    expect(fetch.calls[0]?.method).toBe("POST");
    expect(fetch.calls[0]?.body).toEqual({ title: "Algebra" });
  });

  it("deleteCourse resolves true on 204", async () => {
    const { client, fetch } = clientWith({
      "DELETE /v1/courses/{course_id}": () => coreReply("DELETE /v1/courses/{course_id}", undefined),
    });
    expect(await deleteCourse(client, 7)).toBe(true);
    expect(fetch.calls[0]?.url.pathname).toBe("/v1/courses/7");
  });

  it("getProgress returns the stored doc and revision from the ETag-bearing answer", async () => {
    const { client } = clientWith({
      "GET /v1/courses/{course_id}/progress": () =>
        new Response(JSON.stringify({ revision: 3, doc }), {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: '"3"' },
        }),
    });
    const res = await getProgress(client, 7);
    expect(res.revision).toBe(3);
    expect(res.doc).toEqual(doc);
  });

  it("putProgress sends the raw body with If-Match set to the revision", async () => {
    const { client, fetch } = clientWith({
      "PUT /v1/courses/{course_id}/progress": () =>
        coreReply("PUT /v1/courses/{course_id}/progress", { evidence_written: 2, revision: 4, skipped_items: 0 }),
    });
    const res = await putProgress(client, 7, JSON.stringify(doc), 3);
    expect(res).toEqual({ evidence_written: 2, revision: 4, skipped_items: 0 });
    const call = fetch.calls[0];
    expect(call?.method).toBe("PUT");
    expect(call?.headers.get("If-Match")).toBe('"3"');
    expect(call?.body).toEqual(doc);
  });

  it("regeneratePreview narrows each concept state to the UI union", async () => {
    const { client } = clientWith({
      "GET /v1/courses/{course_id}/regenerate-preview": () =>
        coreReply("GET /v1/courses/{course_id}/regenerate-preview", {
          added: [],
          carried: [{ id: 1, label: "Ratio", mastery: 0.5, state: "learning" }],
          dropped: [{ id: 2, label: "", mastery: 0, state: "missing" }],
        }),
    });
    const res = await regeneratePreview(client, 7);
    expect(res.carried[0]?.state).toBe("learning");
    expect(res.dropped[0]?.state).toBe("missing");
  });

  it("regeneratePreview throws on a concept state the UI does not know", async () => {
    const { client } = clientWith({
      "GET /v1/courses/{course_id}/regenerate-preview": () =>
        coreReply("GET /v1/courses/{course_id}/regenerate-preview", {
          added: [{ id: 3, label: "Sets", mastery: 0, state: "archived" }],
          carried: [],
          dropped: [],
        }),
    });
    await expect(regeneratePreview(client, 7)).rejects.toThrow("unknown concept state from core: archived");
  });

  it("putProgress throws CoreConflictError with the current revision and doc on 412", async () => {
    const { client } = clientWith({
      "PUT /v1/courses/{course_id}/progress": () =>
        new Response(JSON.stringify({ revision: 5, doc }), {
          status: 412,
          headers: { "Content-Type": "application/json" },
        }),
    });
    const failure = await putProgress(client, 7, JSON.stringify(doc), 3).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(failure).toBeInstanceOf(CoreConflictError);
    if (failure instanceof CoreConflictError) {
      expect(failure.revision).toBe(5);
      expect(failure.doc).toEqual(doc);
    }
  });
});
