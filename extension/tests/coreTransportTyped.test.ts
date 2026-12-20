import { describe, expect, it, vi } from "vitest";
import {
  CoreAuthError,
  CoreConflictError,
  CoreTimeoutError,
} from "../src/coreClientErrors";
import { CoreTransport, type BearerSource } from "../src/coreClientTransport";

const BASE = "http://core.test";

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Answer = (sent: Sent) => Response;

/** A fake fetch that records each request and answers it with `answer`. */
function recordingFetch(answer: Answer): {
  fetchImpl: typeof fetch;
  sent: Sent[];
} {
  const sent: Sent[] = [];
  const fetchImpl = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = {
        ...(init?.headers as Record<string, string> | undefined),
      };
      const entry: Sent = {
        url: String(input),
        method: init?.method ?? "GET",
        headers,
        body: typeof init?.body === "string" ? init.body : undefined,
      };
      sent.push(entry);
      return answer(entry);
    },
  );
  return { fetchImpl, sent };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("typed request", () => {
  it("encodes a path value so a slash cannot leave its segment", async () => {
    const { fetchImpl, sent } = recordingFetch(() => json(200, {}));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    await transport.request("GET /v1/learn/courses/{course}/topic-stats", {
      path: { course: "a/b" },
    });

    expect(sent[0]?.url).toBe(`${BASE}/v1/learn/courses/a%2Fb/topic-stats`);
    expect(sent[0]?.method).toBe("GET");
  });

  it("builds the query and skips undefined values", async () => {
    const { fetchImpl, sent } = recordingFetch(() => json(200, { items: [] }));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });
    const before: number | undefined = undefined;

    await transport.request("GET /v1/journal", {
      query: { limit: 5, before_id: before },
    });

    expect(sent[0]?.url).toBe(`${BASE}/v1/journal?limit=5`);
  });

  it("repeats an array query value once per element", async () => {
    const { fetchImpl, sent } = recordingFetch(() => new Response(null, { status: 204 }));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    await transport.request("GET /relay/next", {
      query: { target: ["local", "cloud"], format: 2 },
    });

    expect(sent[0]?.url).toBe(`${BASE}/relay/next?target=local&target=cloud&format=2`);
  });

  it("returns the body of a 200 answer", async () => {
    const { fetchImpl } = recordingFetch(() =>
      json(200, { id: 7, title: "Algebra" }),
    );
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    const course = await transport.request("GET /v1/courses/{course_id}", {
      path: { course_id: 7 },
    });

    expect(course).toEqual({ id: 7, title: "Algebra" });
  });

  it("returns the body of a 201 answer", async () => {
    const { fetchImpl } = recordingFetch(() => json(201, { created: true }));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    const created = await transport.request("POST /v1/courses", {
      body: { title: "New" },
    });

    expect(created).toEqual({ created: true });
  });

  it("returns the body of a 202 answer and sends the JSON body", async () => {
    const { fetchImpl, sent } = recordingFetch(() =>
      json(202, { accepted: true }),
    );
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    const accepted = await transport.request("POST /v1/courses", {
      body: { title: "New" },
    });

    expect(accepted).toEqual({ accepted: true });
    expect(sent[0]?.body).toBe(JSON.stringify({ title: "New" }));
  });

  it("returns undefined for a 204 answer", async () => {
    const { fetchImpl, sent } = recordingFetch(
      () => new Response(null, { status: 204 }),
    );
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    const result = await transport.request("DELETE /v1/courses/{course_id}", {
      path: { course_id: 7 },
    });

    expect(result).toBeUndefined();
    expect(sent[0]?.method).toBe("DELETE");
    expect(sent[0]?.url).toBe(`${BASE}/v1/courses/7`);
  });

  it("requestStatus returns only the status for a non-2xx answer and does not read its body", async () => {
    const res = json(404, { detail: "missing" });
    const { fetchImpl } = recordingFetch(() => res);
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    const result = await transport.requestStatus(
      "GET /v1/courses/{course_id}",
      { path: { course_id: 9 } },
    );

    expect(result).toEqual({ status: 404 });
    expect(res.bodyUsed).toBe(false);
  });

  it("requestStatus returns status and body for a 2xx answer", async () => {
    const { fetchImpl } = recordingFetch(() =>
      json(200, { id: 7, title: "Algebra" }),
    );
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    const result = await transport.requestStatus(
      "GET /v1/courses/{course_id}",
      { path: { course_id: 7 } },
    );

    expect(result).toEqual({ status: 200, body: { id: 7, title: "Algebra" } });
  });

  it("refreshes once after a 401 and retries once with the new bearer", async () => {
    const auth: BearerSource = {
      accessToken: vi.fn(async () => "old"),
      refresh: vi.fn(async () => "new"),
    };
    const { fetchImpl, sent } = recordingFetch((entry) =>
      entry.headers.Authorization === "Bearer new"
        ? json(200, { id: 7 })
        : json(401, {}),
    );
    const transport = new CoreTransport({
      baseUrl: BASE,
      auth,
      timeoutMs: 1000,
      fetchImpl,
    });

    const course = await transport.request("GET /v1/courses/{course_id}", {
      path: { course_id: 7 },
    });

    expect(course).toEqual({ id: 7 });
    expect(auth.refresh).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(2);
  });

  it("throws CoreAuthError when the retry is still refused", async () => {
    const auth: BearerSource = {
      accessToken: vi.fn(async () => "old"),
      refresh: vi.fn(async () => "new"),
    };
    const { fetchImpl } = recordingFetch(() => json(401, {}));
    const transport = new CoreTransport({
      baseUrl: BASE,
      auth,
      timeoutMs: 1000,
      fetchImpl,
    });

    await expect(
      transport.request("GET /v1/courses/{course_id}", {
        path: { course_id: 7 },
      }),
    ).rejects.toBeInstanceOf(CoreAuthError);
  });

  it("throws CoreTimeoutError when the fetch never answers and honours the abort signal", async () => {
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          );
        }),
    );
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 20,
      fetchImpl,
    });

    await expect(
      transport.request("GET /v1/courses/{course_id}", {
        path: { course_id: 7 },
      }),
    ).rejects.toBeInstanceOf(CoreTimeoutError);
  });

  it("throws CoreConflictError carrying revision and doc for a 412 answer", async () => {
    const doc = { revision: 4 };
    const { fetchImpl } = recordingFetch(() => json(412, { revision: 4, doc }));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    const failure = await transport
      .request(
        "PUT /v1/courses/{course_id}/progress",
        { path: { course_id: 7 } },
        { rawBody: "{}", ifMatch: 3 },
      )
      .catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(CoreConflictError);
    expect(failure).toMatchObject({ revision: 4, doc });
  });

  it("sends the ifMatch option as the If-Match header", async () => {
    const { fetchImpl, sent } = recordingFetch(() => json(200, { ok: true }));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    await transport.request(
      "PUT /v1/courses/{course_id}/progress",
      { path: { course_id: 7 } },
      { ifMatch: 3 },
    );

    expect(sent[0]?.headers["If-Match"]).toBe('"3"');
  });

  it("sends the rawBody option byte for byte and ignores the body argument", async () => {
    const { fetchImpl, sent } = recordingFetch(() => json(200, { ok: true }));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });
    const raw = '{  "pages":[1, 2]  }';

    await transport.request(
      "POST /v1/courses",
      { body: { title: "x" } },
      { rawBody: raw },
    );

    expect(sent[0]?.body).toBe(raw);
  });

  it("rejects a missing path value, naming the key", async () => {
    const { fetchImpl } = recordingFetch(() => json(200, {}));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    const call = () =>
      transport.request(
        "GET /v1/courses/{course_id}",
        // @ts-expect-error -- "wrong" is not the path key of this route; course_id is required
        { path: { wrong: 1 } },
      );

    await expect(call()).rejects.toThrow('Missing path value "course_id"');
  });

  it("rejects a path value of dot or dot-dot, which encodeURIComponent does not escape", async () => {
    const { fetchImpl } = recordingFetch(() => json(200, {}));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    await expect(
      transport.request("GET /v1/courses/{course_id}", {
        path: {
          // @ts-expect-error course_id is a string at runtime; Routes types it as number, and the dot guard must still reject it
          course_id: "..",
        },
      }),
    ).rejects.toThrow('Unsafe path value "..", for course_id');
    await expect(
      transport.request("GET /v1/courses/{course_id}", {
        path: {
          // @ts-expect-error course_id is a string at runtime; Routes types it as number, and the dot guard must still reject it
          course_id: ".",
        },
      }),
    ).rejects.toThrow('Unsafe path value ".", for course_id');
  });

  it("requires the body of a route that takes one", async () => {
    const { fetchImpl } = recordingFetch(() => json(202, {}));
    const transport = new CoreTransport({
      baseUrl: BASE,
      timeoutMs: 1000,
      fetchImpl,
    });

    // @ts-expect-error -- POST /v1/courses takes a body; it is required
    const noBody = transport.request("POST /v1/courses", {});

    await expect(noBody).resolves.toEqual({});
  });
});
