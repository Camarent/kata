import { describe, expect, it, vi } from "vitest";
import { CoreClient, CoreConflictError } from "../src/coreClient";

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

describe("typed CoreClient.request", () => {
  it("sends a typed GET with its path value and query to the right URL", async () => {
    const { fetchImpl, sent } = recordingFetch(() => json(200, { job: 5 }));
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl });

    const usage = await client.request("GET /relay/calls/{job_id}", {
      path: { job_id: 5 },
      query: { user_id: 3 },
    });

    expect(usage).toEqual({ job: 5 });
    expect(sent[0]?.url).toBe(`${BASE}/relay/calls/5?user_id=3`);
    expect(sent[0]?.method).toBe("GET");
  });

  it("returns undefined for a typed 204 DELETE", async () => {
    const { fetchImpl, sent } = recordingFetch(
      () => new Response(null, { status: 204 }),
    );
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl });

    const result = await client.request("DELETE /v1/courses/{course_id}", {
      path: { course_id: 7 },
    });

    expect(result).toBeUndefined();
    expect(sent[0]?.method).toBe("DELETE");
    expect(sent[0]?.url).toBe(`${BASE}/v1/courses/7`);
  });

  it("sends a typed 202 POST with its JSON body and returns the answer", async () => {
    const { fetchImpl, sent } = recordingFetch(() =>
      json(202, { accepted: true }),
    );
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl });

    const accepted = await client.request("POST /v1/courses", {
      body: { title: "New" },
    });

    expect(accepted).toEqual({ accepted: true });
    expect(sent[0]?.method).toBe("POST");
    expect(sent[0]?.url).toBe(`${BASE}/v1/courses`);
    expect(sent[0]?.body).toBe(JSON.stringify({ title: "New" }));
  });

  it("throws CoreConflictError and sends If-Match and the raw body for a 412 on a typed PUT", async () => {
    const doc = { revision: 2 };
    const { fetchImpl, sent } = recordingFetch(() =>
      json(412, { revision: 2, doc }),
    );
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl });
    const raw = '{  "pages":[1, 2]  }';

    const failure = await client
      .request(
        "PUT /v1/courses/{course_id}/progress",
        { path: { course_id: 7 } },
        { ifMatch: 2, rawBody: raw },
      )
      .catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(CoreConflictError);
    expect(failure).toMatchObject({ revision: 2, doc });
    expect(sent[0]?.headers["If-Match"]).toBe('"2"');
    expect(sent[0]?.body).toBe(raw);
  });
});

describe("typed CoreClient.requestStatus", () => {
  it("returns only the status for a typed 404 and sends the right URL", async () => {
    const { fetchImpl, sent } = recordingFetch(() =>
      json(404, { detail: "missing" }),
    );
    const client = new CoreClient({ baseUrl: BASE, timeoutMs: 1000, fetchImpl });

    const result = await client.requestStatus(
      "GET /v1/courses/{course_id}",
      { path: { course_id: 9 } },
    );

    expect(result).toEqual({ status: 404 });
    expect(sent[0]?.url).toBe(`${BASE}/v1/courses/9`);
    expect(sent[0]?.method).toBe("GET");
  });
});
