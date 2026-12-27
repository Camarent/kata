import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreReply } from "./helpers/coreMocks";
import type { Routes } from "../src/generated/coreApi";
import {
  CoreAuthError,
  CoreClient,
  CoreConflictError,
  CoreHttpError,
  CoreOfflineError,
  CoreTimeoutError,
  CoreUnreachableError,
  NotKataServerError,
  courseErrorText,
} from "../src/coreClient";

const BASE = "http://127.0.0.1:8080";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** Fake fetch that records calls and answers each one with `reply()`. */
function fakeFetchWith(reply: () => Response) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    return reply();
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

/** Fake core fetch for one route: the answer is the route's typed body, built by coreReply (void body = 204). */
function fakeRoute<K extends keyof Routes>(
  route: K,
  body: Routes[K]["response"],
  init?: { status?: Routes[K]["status"] },
) {
  return fakeFetchWith(() => coreReply(route, body, init));
}

/**
 * Fake core fetch for a reply the generated routes do not declare: an error envelope (401, 404, 409, ...), another
 * status, or an off-contract body. The routes declare success statuses only, so these bodies have no typed source.
 */
function fakeUndeclared(status: number, body: object = {}) {
  return fakeFetchWith(() => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

/** Fake fetch that never answers, but rejects when its signal aborts (like real fetch). */
function hangingFetch(): typeof fetch {
  return ((_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })) as unknown as typeof fetch;
}

/** Fake bearer source: `access` answers in order (the last one repeats); `refreshed` answers a refresh. */
function fakeAuth(access: string[], refreshed: string | null = null) {
  const queue = [...access];
  return {
    accessToken: vi.fn(async () => (queue.length > 1 ? (queue.shift() as string) : queue[0])),
    refresh: vi.fn(async () => refreshed),
  };
}

describe("CoreClient routes", () => {
  it("a slow token refresh does not use up the request budget", async () => {
    // The fake fetch honours the abort signal, so a timer started before the token wait would abort the call.
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return coreReply("POST /jobs", { id: 7 });
    });
    const auth = {
      accessToken: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return "acc-slow";
      }),
      refresh: vi.fn(async () => null),
    };
    const client = new CoreClient({ baseUrl: BASE, auth, timeoutMs: 50, fetchImpl });
    await expect(client.enqueue("page text")).resolves.toBe(7);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("sends the session access token as bearer on every call", async () => {
    const { fn, calls } = fakeRoute("POST /jobs", { id: 7 });
    const auth = fakeAuth(["acc-1", "acc-2"]);
    const client = new CoreClient({ baseUrl: BASE, auth, timeoutMs: 1000, fetchImpl: fn });
    await client.enqueue("page text");
    await client.enqueue("more");
    expect(calls[0].headers["Authorization"]).toBe("Bearer acc-1");
    expect(calls[1].headers["Authorization"]).toBe("Bearer acc-2");
    expect(auth.refresh).not.toHaveBeenCalled();
  });

  it("refreshes once and retries once after a 401, then returns the retry's answer", async () => {
    const seen: (string | undefined)[] = [];
    const answers = [401, 200];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push((init?.headers as Record<string, string>)["Authorization"]);
      return answers.shift() === 401 ? new Response(null, { status: 401 }) : coreReply("POST /jobs", { id: 9 });
    }) as unknown as typeof fetch;
    const auth = fakeAuth(["stale"], "fresh");
    const client = new CoreClient({ baseUrl: BASE, auth, timeoutMs: 1000, fetchImpl });
    expect(await client.enqueue("x")).toBe(9);
    expect(auth.refresh).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["Bearer stale", "Bearer fresh"]);
  });

  it("a slow refresh after a 401 does not abort the retry", async () => {
    // The fake fetch honours the abort signal: a budget still running from the first attempt would abort the retry.
    const answers = [401, 200];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return answers.shift() === 401 ? new Response(null, { status: 401 }) : coreReply("POST /jobs", { id: 9 });
    });
    const auth = {
      accessToken: vi.fn(async () => "stale"),
      refresh: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 60));
        return "fresh";
      }),
    };
    const client = new CoreClient({ baseUrl: BASE, auth, timeoutMs: 50, fetchImpl });
    expect(await client.enqueue("x")).toBe(9);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("throws CoreAuthError when the retry after the refresh is refused too", async () => {
    const { fn, calls } = fakeUndeclared(401, { detail: "nope" });
    const auth = fakeAuth(["stale"], "fresh");
    const client = new CoreClient({ baseUrl: BASE, auth, timeoutMs: 1000, fetchImpl: fn });
    await expect(client.enqueue("x")).rejects.toBeInstanceOf(CoreAuthError);
    expect(auth.refresh).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
  });

  it("throws CoreAuthError on 401 when the refresh finds no session", async () => {
    const { fn, calls } = fakeUndeclared(401, { detail: "nope" });
    const auth = fakeAuth(["stale"], null);
    const client = new CoreClient({ baseUrl: BASE, auth, timeoutMs: 1000, fetchImpl: fn });
    await expect(client.enqueue("x")).rejects.toBeInstanceOf(CoreAuthError);
    expect(calls).toHaveLength(1);
  });

  it("enqueue posts payload to /jobs and returns the id", async () => {
    const { fn, calls } = fakeRoute("POST /jobs", { id: 42 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.enqueue("hello")).toBe(42);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/jobs`);
    expect(calls[0].body).toEqual({ payload: "hello" });
    expect(calls[0].headers["Authorization"]).toBe("Bearer t");
  });

  it("jobStatus gets /jobs/{id} and returns status, topic and known", async () => {
    const answer = { status: "done", topic: { id: 7, category: "c", label: "l" }, known: false };
    const { fn, calls } = fakeRoute("GET /jobs/{job_id}", answer);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.jobStatus(9)).toEqual(answer);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/jobs/9`);
    expect(calls[0].body).toBeUndefined();
  });

  it("setKnown puts status known to /marks/{id}", async () => {
    const { fn, calls } = fakeRoute("PUT /marks/{topic_id}", { topic_id: 7, category: "c", topic: "l", status: "known" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    await client.setKnown(7);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toBe(`${BASE}/marks/7`);
    expect(calls[0].body).toEqual({ status: "known" });
  });

  it("listMarks gets /marks and returns the rows", async () => {
    const rows = [{ topic_id: 7, category: "c", topic: "l", status: "known" }];
    const { fn, calls } = fakeRoute("GET /marks", rows);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.listMarks()).toEqual(rows);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/marks`);
  });

  it("listConceptMarks gets /concepts/marks and returns the rows", async () => {
    const rows = [
      { concept_id: 3, label: "fractions", state: "learning", evidence: "", created_at: "t0", updated_at: "t1" },
    ];
    const { fn, calls } = fakeRoute("GET /concepts/marks", rows);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.listConceptMarks()).toEqual(rows);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/concepts/marks`);
    expect(calls[0].body).toBeUndefined();
  });

  it("setConceptMark puts state and evidence to /concepts/{id}/mark", async () => {
    const answer = { concept_id: 3, label: "fractions", state: "known", evidence: "quiz", created_at: "t0", updated_at: "t1" };
    const { fn, calls } = fakeRoute("PUT /concepts/{concept_id}/mark", answer);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.setConceptMark(3, "known", "quiz")).toEqual(answer);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toBe(`${BASE}/concepts/3/mark`);
    expect(calls[0].body).toEqual({ state: "known", evidence: "quiz" });
  });

  it("setConceptMark sends empty evidence when none is given", async () => {
    const { fn, calls } = fakeRoute("PUT /concepts/{concept_id}/mark", { concept_id: 5, label: "new", state: "new", evidence: "", created_at: "t0", updated_at: "t1" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    await client.setConceptMark(5, "new");
    expect(calls[0].body).toEqual({ state: "new", evidence: "" });
  });

  it("lessonCheck posts concept_ids to /lesson-check and returns the results array", async () => {
    const results = [
      { concept_id: 3, label: "fractions", state: "abstain", source: "none", evidence: "" },
    ];
    const { fn, calls } = fakeRoute("POST /lesson-check", { results });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.lessonCheck([3, 4])).toEqual(results);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/lesson-check`);
    expect(calls[0].body).toEqual({ concept_ids: [3, 4] });
  });

  it("sends no Authorization header when there is no token", async () => {
    const { fn, calls } = fakeRoute("GET /marks", []);
    const client = new CoreClient({ baseUrl: `${BASE}/`, timeoutMs: 1000, fetchImpl: fn });
    await client.listMarks();
    expect(calls[0].headers["Authorization"]).toBeUndefined();
    expect(calls[0].url).toBe(`${BASE}/marks`);
  });
});

describe("CoreClient errors", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("times out when the core never answers", async () => {
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 500, fetchImpl: hangingFetch() });
    const pending = client.listMarks();
    const assertion = expect(pending).rejects.toBeInstanceOf(CoreTimeoutError);
    await vi.advanceTimersByTimeAsync(500);
    await assertion;
  });

  it("throws CoreOfflineError when the network fails", async () => {
    const failing = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 500, fetchImpl: failing });
    await expect(client.jobStatus(1)).rejects.toBeInstanceOf(CoreOfflineError);
  });

  it("throws CoreAuthError on 401", async () => {
    const { fn } = fakeUndeclared(401, { detail: "nope" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["bad"]), timeoutMs: 500, fetchImpl: fn });
    await expect(client.enqueue("x")).rejects.toBeInstanceOf(CoreAuthError);
  });

  it("throws CoreHttpError on other failures", async () => {
    const { fn } = fakeUndeclared(404, { detail: "job not found" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const err = await client.jobStatus(3).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect((err as CoreHttpError).status).toBe(404);
  });

  it("throws CoreHttpError with 404 when a concept is missing", async () => {
    const { fn } = fakeUndeclared(404, { detail: "concept not found" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const err = await client.setConceptMark(99, "known").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect((err as CoreHttpError).status).toBe(404);
  });

  it("accepts a 204 answer without a body", async () => {
    const { fn } = fakeFetchWith(() => new Response(null, { status: 204 }));
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    await expect(client.setKnown(7)).resolves.toBeUndefined();
  });
});

describe("CoreClient course routes", () => {
  it("listCourses gets /v1/courses and keeps only ready courses", async () => {
    const items = [
      { id: 2, title: "B", status: "ready", concept_ids: [1], error: null, created_at: "t", updated_at: "t", open_url: null, publish_state: "private", version: 1 },
      { id: 1, title: "A", status: "building", concept_ids: [], error: null, created_at: "t", updated_at: "t", open_url: null, publish_state: "private", version: 1 },
    ];
    const { fn, calls } = fakeRoute("GET /v1/courses", { items, next_before_id: null, limit: 10, total: 2 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const courses = await client.courses.listCourses();
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/v1/courses`);
    expect(calls[0].headers["Authorization"]).toBe("Bearer t");
    expect(courses.map((c) => c.id)).toEqual([2]);
  });

  it("getProgress gets the progress document and revision", async () => {
    const { fn, calls } = fakeRoute("GET /v1/courses/{course_id}/progress", { revision: 3, doc: { items: { "7": { ok: 1, bad: 0 } } } });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const progress = await client.courses.getProgress(5);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/v1/courses/5/progress`);
    expect(progress).toEqual({ revision: 3, doc: { items: { "7": { ok: 1, bad: 0 } } } });
  });

  it("putProgress sends the doc as the raw body with If-Match set to the revision", async () => {
    const { fn, calls } = fakeRoute("PUT /v1/courses/{course_id}/progress", { revision: 4, evidence_written: 2, skipped_items: 0 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const doc = '{"items":{"7":{"ok":1,"bad":0}}}';
    expect(await client.courses.putProgress(5, doc, 3)).toEqual({ revision: 4, evidence_written: 2, skipped_items: 0 });
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toBe(`${BASE}/v1/courses/5/progress`);
    expect(calls[0].headers["If-Match"]).toBe('"3"');
    expect(calls[0].headers["Content-Type"]).toBe("application/json");
    expect(calls[0].body).toEqual({ items: { "7": { ok: 1, bad: 0 } } });
  });

  it("putProgress throws CoreConflictError with the stored revision and doc on 412", async () => {
    const stored = { items: { "7": { ok: 2, bad: 1 } } };
    const { fn } = fakeUndeclared(412, { revision: 6, doc: stored });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const err = await client.courses.putProgress(5, "{}", 3).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreConflictError);
    expect((err as CoreConflictError).status).toBe(412);
    expect((err as CoreConflictError).revision).toBe(6);
    expect((err as CoreConflictError).doc).toEqual(stored);
  });

  it("putProgress keeps CoreHttpError with status 413 for an oversized doc", async () => {
    const { fn } = fakeUndeclared(413, { detail: "progress document too large" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const err = await client.courses.putProgress(5, "{}", 3).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect((err as CoreHttpError).status).toBe(413);
  });

  it("course calls throw CoreAuthError on 401", async () => {
    const { fn } = fakeUndeclared(401, { detail: "nope" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["bad"]), timeoutMs: 500, fetchImpl: fn });
    await expect(client.courses.getProgress(5)).rejects.toBeInstanceOf(CoreAuthError);
    await expect(client.courses.putProgress(5, "{}", 1)).rejects.toBeInstanceOf(CoreAuthError);
  });
});

describe("CoreClient course create, delete and limits", () => {
  const ready = {
    id: 2,
    title: "B",
    status: "ready",
    concept_ids: [1],
    error: null,
    created_at: "t",
    updated_at: "t",
    open_url: null,
    publish_state: "private",
    version: 1,
  };

  it("listCoursesMeta returns courses of every status plus limit and total", async () => {
    const building = { ...ready, id: 1, status: "building" };
    const items = [ready, building];
    const { fn, calls } = fakeRoute("GET /v1/courses", { items, next_before_id: null, limit: 10, total: 2 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    expect(await client.courses.listCoursesMeta()).toEqual({ items, limit: 10, next_before_id: null, total: 2 });
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/v1/courses`);
  });

  it("listCourses keeps its shape when the page also carries limit and total", async () => {
    const { fn } = fakeRoute("GET /v1/courses", { items: [ready], next_before_id: null, limit: 10, total: 1 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    expect(await client.courses.listCourses()).toEqual([ready]);
  });

  it("createCourse posts the title to /v1/courses and returns the accepted course", async () => {
    const accepted = { ...ready, status: "building", job_id: 77 };
    const { fn, calls } = fakeRoute("POST /v1/courses", accepted, { status: 202 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    expect(await client.courses.createCourse("Rust basics")).toEqual(accepted);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/v1/courses`);
    expect(calls[0].body).toEqual({ title: "Rust basics" });
    expect(calls[0].headers["Authorization"]).toBe("Bearer t");
  });

  it("regeneratePreview gets /v1/courses/{id}/regenerate-preview and returns the carried, added and dropped concepts", async () => {
    const preview = { carried: [{ id: 3, label: "Ports", state: "new", mastery: 0 }], added: [], dropped: [] };
    const { fn, calls } = fakeRoute("GET /v1/courses/{course_id}/regenerate-preview", preview);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    expect(await client.courses.regeneratePreview(7)).toEqual(preview);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/v1/courses/7/regenerate-preview`);
  });

  it("regenerateCourse posts to /v1/courses/{id}/regenerate and returns the accepted course", async () => {
    const accepted = { ...ready, id: 7, status: "building", job_id: 78 };
    const { fn, calls } = fakeRoute("POST /v1/courses/{course_id}/regenerate", accepted, { status: 202 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    expect(await client.courses.regenerateCourse(7)).toEqual(accepted);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/v1/courses/7/regenerate`);
    expect(calls[0].headers["Authorization"]).toBe("Bearer t");
  });

  it("createCourse with a list id posts the title to /v1/lists/{list_id}/course", async () => {
    const accepted = { ...ready, status: "building", job_id: 78 };
    const { fn, calls } = fakeRoute("POST /v1/lists/{list_id}/course", accepted, { status: 202 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    expect(await client.courses.createCourse("Rust basics", 7)).toEqual(accepted);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/v1/lists/7/course`);
    expect(calls[0].body).toEqual({ title: "Rust basics" });
  });

  it("createCourse throws CoreHttpError carrying course_limit from a 409 body", async () => {
    const { fn } = fakeUndeclared(409, { detail: { code: "course_limit", message: "course limit of 3 reached" } });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const err = await client.courses.createCourse("X").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect((err as CoreHttpError).status).toBe(409);
    expect((err as CoreHttpError).code).toBe("course_limit");
  });

  it("createCourse carries course_name_taken from a 409 body", async () => {
    const { fn } = fakeUndeclared(409, { detail: { code: "course_name_taken", message: "taken" } });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const err = await client.courses.createCourse("X").catch((e: unknown) => e);
    expect((err as CoreHttpError).code).toBe("course_name_taken");
  });

  it("createCourse carries course_title_empty from a 422 body", async () => {
    const { fn } = fakeUndeclared(422, { detail: { code: "course_title_empty", message: "course title is empty" } });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const err = await client.courses.createCourse("  ").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect((err as CoreHttpError).status).toBe(422);
    expect((err as CoreHttpError).code).toBe("course_title_empty");
  });

  it("CoreHttpError has no code when the body detail is a plain string or missing", async () => {
    const plain = fakeUndeclared(404, { detail: "job not found" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: plain.fn });
    const err = await client.jobStatus(3).catch((e: unknown) => e);
    expect((err as CoreHttpError).code).toBeUndefined();

    const bare = fakeUndeclared(500, {});
    const client2 = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: bare.fn });
    const err2 = await client2.jobStatus(3).catch((e: unknown) => e);
    expect((err2 as CoreHttpError).code).toBeUndefined();
  });

  it("deleteCourse sends DELETE to /v1/courses/{id} and resolves true on 204", async () => {
    const { fn, calls } = fakeRoute("DELETE /v1/courses/{course_id}", undefined);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    expect(await client.courses.deleteCourse(9)).toBe(true);
    expect(calls[0].method).toBe("DELETE");
    expect(calls[0].url).toBe(`${BASE}/v1/courses/9`);
    expect(calls[0].headers["Authorization"]).toBe("Bearer t");
  });

  it("deleteCourse resolves false on 404 (already gone)", async () => {
    const { fn } = fakeUndeclared(404, { detail: { code: "course_not_found", message: "no such course" } });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    expect(await client.courses.deleteCourse(9)).toBe(false);
  });

  it("deleteCourse throws CoreHttpError on other failures", async () => {
    const { fn } = fakeUndeclared(500, {});
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const err = await client.courses.deleteCourse(9).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect((err as CoreHttpError).status).toBe(500);
  });

  it("deleteCourse throws CoreAuthError on 401", async () => {
    const { fn } = fakeUndeclared(401, { detail: "nope" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["bad"]), timeoutMs: 500, fetchImpl: fn });
    await expect(client.courses.deleteCourse(9)).rejects.toBeInstanceOf(CoreAuthError);
  });

  it("courseErrorText maps the three course codes to short texts", () => {
    const withCode = (code: string) => new CoreHttpError(409, code);
    expect(courseErrorText(withCode("course_limit"))).toBe(
      "You have reached your course limit. Delete a course to add another.",
    );
    expect(courseErrorText(withCode("course_name_taken"))).toBe(
      "A course with this name already exists. Choose another title.",
    );
    expect(courseErrorText(new CoreHttpError(422, "course_title_empty"))).toBe("Enter a course title.");
  });

  it("courseErrorText maps needs_cloud to the short cloud-token text", () => {
    expect(courseErrorText(new CoreHttpError(409, "needs_cloud"))).toBe(
      "This needs a cloud model. Add a cloud token to turn it on.",
    );
  });

  it("courseErrorText falls back to the generic text for other errors", () => {
    const generic = "Could not save the course. Try again.";
    expect(courseErrorText(new CoreHttpError(500))).toBe(generic);
    expect(courseErrorText(new CoreHttpError(409, "something_new"))).toBe(generic);
    expect(courseErrorText(new CoreOfflineError())).toBe(generic);
    expect(courseErrorText("boom")).toBe(generic);
  });
});

describe("CoreClient health probe", () => {
  const KATA_OK: Routes["GET /v1/health/deep"]["response"] = { status: "ok", checks: { db: true, migrations: true }, cloud_usage: {} };

  it("GETs /v1/health/deep without an Authorization header and resolves with the report", async () => {
    const { fn, calls } = fakeRoute("GET /v1/health/deep", KATA_OK);
    const client = new CoreClient({ baseUrl: `${BASE}/`, auth: fakeAuth(["tok-1"]), timeoutMs: 500, fetchImpl: fn });
    await expect(client.probe()).resolves.toEqual(KATA_OK);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/v1/health/deep`);
    expect(calls[0].headers["Authorization"]).toBeUndefined();
  });

  it("resolves for a kata 503 'fail' report, so the caller can show the failed checks", async () => {
    const failed = { status: "fail", failed: ["db"], checks: { db: false, migrations: false }, cloud_usage: {} };
    const { fn } = fakeUndeclared(503, failed);
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 500, fetchImpl: fn });
    await expect(client.probe()).resolves.toMatchObject({ status: "fail", checks: { db: false } });
  });

  it("throws CoreUnreachableError when the network fails", async () => {
    const failing = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 500, fetchImpl: failing });
    await expect(client.probe()).rejects.toBeInstanceOf(CoreUnreachableError);
  });

  it("throws CoreUnreachableError when the address never answers", async () => {
    vi.useFakeTimers();
    try {
      const client = new CoreClient({ baseUrl: BASE, timeoutMs: 500, fetchImpl: hangingFetch() });
      const pending = client.probe();
      const assertion = expect(pending).rejects.toBeInstanceOf(CoreUnreachableError);
      await vi.advanceTimersByTimeAsync(500);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("throws NotKataServerError on a 200 JSON reply that is not the health document", async () => {
    const { fn } = fakeUndeclared(200, { hello: "world" });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 500, fetchImpl: fn });
    await expect(client.probe()).rejects.toBeInstanceOf(NotKataServerError);
  });

  it("throws NotKataServerError on a 200 reply with a non-JSON body", async () => {
    const html = vi.fn(async () => new Response("<html>router</html>", { status: 200 })) as unknown as typeof fetch;
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 500, fetchImpl: html });
    await expect(client.probe()).rejects.toBeInstanceOf(NotKataServerError);
  });

  it("throws NotKataServerError when checks are not a map of booleans", async () => {
    const { fn } = fakeUndeclared(200, { status: "ok", checks: { db: "yes" } });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 500, fetchImpl: fn });
    await expect(client.probe()).rejects.toBeInstanceOf(NotKataServerError);
  });
});

describe("CoreClient modelhost jobs", () => {
  it("each modelhost enqueue posts its kind and payload to /jobs and returns the id", async () => {
    const { fn, calls } = fakeRoute("POST /jobs", { id: 5 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.modelhost.modelhostUp()).toBe(5);
    expect(await client.modelhost.modelhostUse("ollama")).toBe(5);
    expect(await client.modelhost.modelhostMeasure()).toBe(5);
    expect(await client.modelhost.modelhostStatus()).toBe(5);
    expect(calls.map((c) => c.url)).toEqual([`${BASE}/jobs`, `${BASE}/jobs`, `${BASE}/jobs`, `${BASE}/jobs`]);
    expect(calls.map((c) => c.method)).toEqual(["POST", "POST", "POST", "POST"]);
    expect(calls.map((c) => c.body)).toEqual([
      { payload: "{}", kind: "modelhost.up" },
      { payload: '{"engine":"ollama"}', kind: "modelhost.use" },
      { payload: "{}", kind: "modelhost.measure" },
      { payload: "{}", kind: "modelhost.status" },
    ]);
    expect(calls[0].headers["Authorization"]).toBe("Bearer t");
  });

  it("modelhostUse sends the chosen engine in the payload", async () => {
    const { fn, calls } = fakeRoute("POST /jobs", { id: 6 });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    expect(await client.modelhost.modelhostUse("none")).toBe(6);
    expect(calls[0].body).toEqual({ payload: '{"engine":"none"}', kind: "modelhost.use" });
  });

  it("a 422 from a modelhost enqueue surfaces as CoreHttpError with the status and code", async () => {
    const { fn } = fakeUndeclared(422, { detail: { code: "bad_payload" } });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    const err = await client.modelhost.modelhostUse("strata").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect((err as CoreHttpError).status).toBe(422);
    expect((err as CoreHttpError).code).toBe("bad_payload");
  });

  it("modelhostResult returns pending while the job has no output", async () => {
    const { fn, calls } = fakeRoute("GET /jobs/{job_id}", { status: "queued", topic: null, known: null, output: null });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    expect(await client.modelhost.modelhostResult(11)).toBe("pending");
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/jobs/11`);
  });

  it("modelhostResult returns the output of a done job", async () => {
    const output = { ok: true, text: "running", capabilities: { gpu: false } };
    const { fn } = fakeRoute("GET /jobs/{job_id}", { status: "done", topic: null, known: null, output });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    expect(await client.modelhost.modelhostResult(12)).toEqual(output);
  });

  it("modelhostResult returns the failure code of a failed job", async () => {
    const { fn } = fakeRoute("GET /jobs/{job_id}", { status: "failed", topic: null, known: null, output: { error: "relay_offline" } });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    expect(await client.modelhost.modelhostResult(13)).toEqual({ failed: true, reason: "relay_offline", detail: [] });
  });

  it("modelhostResult returns a null reason when a failed job stored no code", async () => {
    const { fn } = fakeRoute("GET /jobs/{job_id}", { status: "failed", topic: null, known: null, output: null });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    expect(await client.modelhost.modelhostResult(14)).toEqual({ failed: true, reason: null, detail: [] });
  });

  it("modelhostResult returns the per-provider detail of a failed job, dropping malformed entries", async () => {
    const output = {
      error: "relay_offline",
      detail: [{ provider: "ollama", outcome: "timeout" }, { provider: 3, outcome: "x" }, "junk"],
    };
    const { fn } = fakeRoute("GET /jobs/{job_id}", { status: "failed", topic: null, known: null, output });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    expect(await client.modelhost.modelhostResult(15)).toEqual({
      failed: true,
      reason: "relay_offline",
      detail: [{ provider: "ollama", outcome: "timeout" }],
    });
  });
});

describe("CoreClient scan calls", () => {
  it("scanClassify queues scan.classify with the page key, chunk heads and taxonomy", async () => {
    const { fn, calls } = fakeRoute("POST /jobs", { id: 21 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    const chunks = [{ id: 0, head: "page text" }];
    expect(await client.scanClassify("https://ex.test/p", chunks, "tax")).toBe(21);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/jobs`);
    expect(calls[0].body).toEqual({
      payload: JSON.stringify({ page_key: "https://ex.test/p", chunks, taxonomy: "tax" }),
      kind: "scan.classify",
    });
  });

  it("scanExtract queues scan.extract with area_id, topic_id, page_key, int block ids and hashes, area, topic and known", async () => {
    const { fn, calls } = fakeRoute("POST /jobs", { id: 22 });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    const input = {
      areaId: 3,
      topicId: 7,
      pageKey: "https://ex.test/p",
      blocks: [{ id: 0, text: "a block", blockHash: "b1a2b3c4d" }],
      area: "Maths",
      topic: "Algebra",
      known: ["sum"],
    };
    expect(await client.scanExtract(input)).toBe(22);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/jobs`);
    expect(calls[0].body).toEqual({
      payload: JSON.stringify({
        area_id: 3,
        topic_id: 7,
        page_key: "https://ex.test/p",
        blocks: [{ id: 0, text: "a block", block_hash: "b1a2b3c4d" }],
        area: "Maths",
        topic: "Algebra",
        known: ["sum"],
      }),
      kind: "scan.extract",
    });
  });

  it("getClassification gets /scan/classification with the encoded page key and maps the reply", async () => {
    const pageKey = "https://ex.test/p?a=1&b=2";
    const { fn, calls } = fakeRoute("GET /scan/classification", {
      area_id: 3,
      topic_id: 7,
      area: "Maths",
      topic: "Algebra",
      candidates: [{ topic_id: 8, area: "Maths", topic: "Geometry" }],
    });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    const out = await client.getClassification(pageKey);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/scan/classification?page_key=${encodeURIComponent(pageKey)}`);
    expect(out).toEqual({
      area_id: 3,
      topic_id: 7,
      area: "Maths",
      topic: "Algebra",
      candidates: [{ topic_id: 8, area: "Maths", topic: "Geometry" }],
    });
  });

  it("getClassification resolves null on 404 (no classification yet)", async () => {
    const { fn } = fakeUndeclared(404, { detail: "not found" });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    expect(await client.getClassification("https://ex.test/none")).toBeNull();
  });

  it("getClassification throws CoreHttpError on other failures", async () => {
    const { fn } = fakeUndeclared(500, { detail: "boom" });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    const err = await client.getClassification("https://ex.test/p").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect((err as CoreHttpError).status).toBe(500);
  });

  it("chooseConcept posts topic, word and concept to /scan/choice", async () => {
    const { fn, calls } = fakeRoute("POST /scan/choice", undefined);
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    await client.chooseConcept(7, "sum", 40);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/scan/choice`);
    expect(calls[0].body).toEqual({ topic_id: 7, word: "sum", concept_id: 40 });
  });

  it("reassignConcept posts topic, word and both concept ids to /scan/reassign", async () => {
    const { fn, calls } = fakeRoute("POST /scan/reassign", undefined);
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    await client.reassignConcept(7, "sum", 40, 41);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/scan/reassign`);
    expect(calls[0].body).toEqual({ topic_id: 7, word: "sum", from_concept_id: 40, to_concept_id: 41 });
  });

  it("undoConceptMerge posts to /concepts/merges/{id}/undo with the merge id in the path", async () => {
    const { fn, calls } = fakeRoute("POST /concepts/merges/{merge_id}/undo", undefined);
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    await client.undoConceptMerge(12);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/concepts/merges/12/undo`);
  });

  it("a scan concept item without alsoKnownAs parses: its fields come through and alsoKnownAs stays unset", async () => {
    const concept = { word: "sum", conceptId: 40, label: "sum", definition: "", state: "known", candidates: [] };
    const { fn } = fakeRoute("GET /jobs/{job_id}", {
      status: "done",
      topic: null,
      known: null,
      output: { blocks: [{ blockId: 3, concepts: [concept] }] },
    });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    const out = (await client.jobStatus(9)).output as { blocks: { concepts: Record<string, unknown>[] }[] };
    const item = out.blocks[0].concepts[0];
    expect(item).toEqual(concept);
    expect("alsoKnownAs" in item).toBe(false);
  });

  it("topicOverview gets /scan/overview for the topic and maps the counts and concepts", async () => {
    const { fn, calls } = fakeRoute("GET /scan/overview", {
      topicId: 7,
      area: "Maths",
      topic: "Algebra",
      counts: { new: 1, learning: 2, known: 3 },
      concepts: [{ conceptId: 40, label: "sum", state: "known" }],
    });
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl: fn });
    const out = await client.topicOverview(7);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/scan/overview?topic_id=7`);
    expect(out).toEqual({
      topicId: 7,
      area: "Maths",
      topic: "Algebra",
      counts: { new: 1, learning: 2, known: 3 },
      concepts: [{ conceptId: 40, label: "sum", state: "known" }],
    });
  });
});

describe("CoreClient review calls", () => {
  it("reviewTree gets /v1/review/tree with q, repeated states and ids, and returns the tree", async () => {
    const tree = [
      {
        area: "Maths",
        counts: { new: 1, learning: 0, known: 2 },
        topics: [{ topicId: 3, topic: "Algebra", counts: { new: 1, learning: 0, known: 2 } }],
      },
    ];
    const { fn, calls } = fakeRoute("GET /v1/review/tree", tree);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    const result = await client.reviewTree({ q: "sum", states: ["new", "known"], ids: [4, 9] });
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/v1/review/tree?q=sum&state=new&state=known&ids=4%2C9`);
    expect(calls[0].headers["Authorization"]).toBe("Bearer t");
    expect(result).toEqual(tree);
  });

  it("reviewTree with an empty ids set sends ids= and no filter when none is given", async () => {
    const { fn, calls } = fakeRoute("GET /v1/review/tree", []);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.reviewTree({ ids: [] })).toEqual([]);
    expect(calls[0].url).toBe(`${BASE}/v1/review/tree?ids=`);
    await client.reviewTree();
    expect(calls[1].url).toBe(`${BASE}/v1/review/tree`);
  });

  it("reviewConcepts gets /v1/review/concepts with filters, sort and order, and returns the rows", async () => {
    const rows = [
      {
        concept_id: 7,
        label: "sum",
        state: "learning",
        added_at: "2026-11-01T00:00:00",
        last_viewed_at: null,
        relevance: 2,
      },
    ];
    const { fn, calls } = fakeRoute("GET /v1/review/concepts", rows);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    const result = await client.reviewConcepts({
      q: "su",
      states: ["learning"],
      ids: [7],
      sort: "relevance",
      order: "desc",
    });
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(
      `${BASE}/v1/review/concepts?q=su&state=learning&ids=7&sort=relevance&order=desc`,
    );
    expect(result).toEqual(rows);
  });
});

describe("CoreClient concept lists, ignored, aliases, summary and jokes", () => {
  const rowsOf = {
    sorted: [{ concept_id: 3, label: "fractions", state: "new", added_at: "t0", last_viewed_at: null, relevance: 2 }],
    ignored: [{ concept_id: 4, label: "decimals" }],
    alias: [{ id: 9, concept_id: 3, alias: "parts", private: true }],
    joke: { text: "ha", source_id: "s1", attribution: "A", licence_name: "CC0", licence_url: "https://x" },
    sources: [{ id: "s1", attribution: "A", licence_name: "CC0", licence_url: "https://x" }],
  };

  it("sortedConcepts gets /concepts/sorted with sort and order and returns the rows", async () => {
    const { fn, calls } = fakeRoute("GET /concepts/sorted", rowsOf.sorted);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.sortedConcepts("added", "desc")).toEqual(rowsOf.sorted);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/concepts/sorted?sort=added&order=desc`);
  });

  it("sortedConcepts defaults to name ascending", async () => {
    const { fn, calls } = fakeRoute("GET /concepts/sorted", []);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    await client.sortedConcepts();
    expect(calls[0].url).toBe(`${BASE}/concepts/sorted?sort=name&order=asc`);
  });

  it("blockState posts concept_ids to /concepts/block-state and returns the state", async () => {
    const { fn, calls } = fakeRoute("POST /concepts/block-state", { state: "mixed" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.blockState([3, 4])).toBe("mixed");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/concepts/block-state`);
    expect(calls[0].body).toEqual({ concept_ids: [3, 4] });
  });

  it("markConceptViewed posts to /concepts/{id}/viewed and accepts the 204", async () => {
    const { fn, calls } = fakeRoute("POST /concepts/{concept_id}/viewed", undefined);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    await expect(client.library.markConceptViewed(3)).resolves.toBeUndefined();
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/concepts/3/viewed`);
  });

  it("listIgnored gets /concepts/ignored and returns the rows", async () => {
    const { fn, calls } = fakeRoute("GET /concepts/ignored", rowsOf.ignored);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.library.listIgnored()).toEqual(rowsOf.ignored);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/concepts/ignored`);
  });

  it("listConceptAliases gets /concepts/{id}/aliases and returns the rows", async () => {
    const { fn, calls } = fakeRoute("GET /concepts/{concept_id}/aliases", rowsOf.alias);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.library.listConceptAliases(3)).toEqual(rowsOf.alias);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/concepts/3/aliases`);
  });

  it("addConceptAlias posts the alias to /concepts/{id}/aliases and returns the new alias", async () => {
    const { fn, calls } = fakeRoute("POST /concepts/{concept_id}/aliases", rowsOf.alias[0]);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.library.addConceptAlias(3, "parts")).toEqual(rowsOf.alias[0]);
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/concepts/3/aliases`);
    expect(calls[0].body).toEqual({ alias: "parts" });
  });

  it("addConceptAlias throws CoreHttpError with 409 when the alias exists", async () => {
    const { fn } = fakeUndeclared(409, { detail: "alias already exists" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: fn });
    const err = await client.library.addConceptAlias(3, "parts").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CoreHttpError);
    expect((err as CoreHttpError).status).toBe(409);
  });

  it("requestSummary posts url and text to /summary and returns the cached summary", async () => {
    const { fn, calls } = fakeRoute("POST /summary", { status: "done", summary: "short" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.library.requestSummary("https://p", "page")).toEqual({ status: "done", summary: "short" });
    expect(calls[0].method).toBe("POST");
    expect(calls[0].url).toBe(`${BASE}/summary`);
    expect(calls[0].body).toEqual({ url: "https://p", text: "page" });
  });

  it("requestSummary returns the queued job id on 202", async () => {
    const { fn } = fakeRoute("POST /summary", { id: 12 }, { status: 202 });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.library.requestSummary("https://p", "page")).toEqual({ id: 12 });
  });

  it("cachedSummary gets /summary with url and text_sha256 and returns the summary", async () => {
    const { fn, calls } = fakeRoute("GET /summary", { summary: "short" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.library.cachedSummary("https://p", "abc")).toBe("short");
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/summary?url=https%3A%2F%2Fp&text_sha256=abc`);
  });

  it("cachedSummary resolves null on 404 (nothing cached)", async () => {
    const { fn } = fakeUndeclared(404, { detail: "summary not found" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    await expect(client.library.cachedSummary("https://p", "abc")).resolves.toBeNull();
  });

  it("nextJoke gets /jokes/next and returns the joke with its attribution", async () => {
    const { fn, calls } = fakeRoute("GET /jokes/next", rowsOf.joke);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.library.nextJoke()).toEqual(rowsOf.joke);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toBe(`${BASE}/jokes/next`);
  });

  it("nextJoke resolves null on 404 (jokes disabled or cache empty)", async () => {
    const { fn } = fakeUndeclared(404, { detail: "no joke cached" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    await expect(client.library.nextJoke()).resolves.toBeNull();
  });

  it("listJokeSources gets /jokes/sources and returns the sources", async () => {
    const { fn, calls } = fakeRoute("GET /jokes/sources", rowsOf.sources);
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 1000, fetchImpl: fn });
    expect(await client.library.listJokeSources()).toEqual(rowsOf.sources);
    expect(calls[0].url).toBe(`${BASE}/jokes/sources`);
  });

  const calls401: [string, (c: CoreClient) => Promise<unknown>][] = [
    ["sortedConcepts", (c) => c.sortedConcepts()],
    ["blockState", (c) => c.blockState([3])],
    ["markConceptViewed", (c) => c.library.markConceptViewed(3)],
    ["listIgnored", (c) => c.library.listIgnored()],
    ["listConceptAliases", (c) => c.library.listConceptAliases(3)],
    ["addConceptAlias", (c) => c.library.addConceptAlias(3, "parts")],
    ["requestSummary", (c) => c.library.requestSummary("https://p", "page")],
    ["cachedSummary", (c) => c.library.cachedSummary("https://p", "abc")],
    ["nextJoke", (c) => c.library.nextJoke()],
    ["listJokeSources", (c) => c.library.listJokeSources()],
  ];

  it.each(calls401)("%s throws CoreAuthError on 401", async (_name, call) => {
    const { fn } = fakeUndeclared(401, { detail: "nope" });
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["bad"]), timeoutMs: 500, fetchImpl: fn });
    await expect(call(client)).rejects.toBeInstanceOf(CoreAuthError);
  });

  it.each(calls401)("%s throws CoreOfflineError when the network fails", async (_name, call) => {
    const failing = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    const client = new CoreClient({ baseUrl: BASE, auth: fakeAuth(["t"]), timeoutMs: 500, fetchImpl: failing });
    await expect(call(client)).rejects.toBeInstanceOf(CoreOfflineError);
  });
});
