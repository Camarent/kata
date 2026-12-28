// @ts-nocheck
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CloudFetch } from "../src/cloudAdapters";
import { askAnthropic, testCloudKey } from "../src/cloudCall";
import {
  ANTHROPIC_API_VERSION,
  CLOUD_CALL_TIMEOUT_MS,
  RELAY_MAX_ANSWER_BYTES,
} from "../src/config";
import type { StoredCloudKey } from "../src/cloudKey";

const KEY = "sk-ant-api03-SECRETVALUE1234";
const stored: StoredCloudKey = {
  apiKey: KEY,
  baseUrl: "https://api.anthropic.com",
  kind: "anthropic",
  model: "claude-haiku-5-5",
};
const request = {
  model: "claude-test",
  max_tokens: 16,
  messages: [{ role: "user", content: "hi" }],
};

type Recorded = { url: string; init: RequestInit };

/** Fake fetch that answers with a canned Response and records each call. */
function fakeFetch(respond: () => Response): {
  fetchFn: CloudFetch;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fetchFn: CloudFetch = async (url, init) => {
    calls.push({ url, init });
    return respond();
  };
  return { fetchFn, calls };
}

/** Fake fetch that rejects with a network error. */
function failingFetch(): CloudFetch {
  return async () => {
    throw new TypeError("network down");
  };
}

/** Fake fetch that never answers until the request signal aborts. */
function hangingFetch(): CloudFetch {
  return (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () =>
        reject(new Error("aborted")),
      );
    });
}

function headersOf(init: RequestInit): Record<string, string> {
  return init.headers as Record<string, string>;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("askAnthropic", () => {
  it("returns the raw body text on success", async () => {
    const body = '{"content":[{"type":"text","text":"ok"}]}';
    const { fetchFn } = fakeFetch(() => new Response(body, { status: 200 }));
    expect(await askAnthropic(fetchFn, stored, request)).toEqual({
      kind: "answer",
      body,
    });
  });

  it("POSTs to baseUrl plus /v1/messages with the Anthropic headers and the request as JSON", async () => {
    const { fetchFn, calls } = fakeFetch(
      () => new Response("{}", { status: 200 }),
    );
    await askAnthropic(fetchFn, stored, request);
    const [call] = calls;
    expect(call?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(call?.init.method).toBe("POST");
    expect(call?.init.redirect).toBe("error");
    expect(headersOf(call?.init ?? {})).toEqual({
      "x-api-key": KEY,
      "anthropic-version": ANTHROPIC_API_VERSION,
      "anthropic-dangerous-direct-browser-access": "true",
      "Content-Type": "application/json",
    });
    expect(call?.init.body).toBe(JSON.stringify(request));
  });

  it("maps 401 and 403 to auth", async () => {
    for (const status of [401, 403]) {
      const { fetchFn } = fakeFetch(() => new Response("{}", { status }));
      expect(await askAnthropic(fetchFn, stored, request)).toEqual({
        kind: "failure",
        reason: "auth",
      });
    }
  });

  it("maps other non-ok statuses to model_error", async () => {
    const { fetchFn } = fakeFetch(() => new Response("{}", { status: 500 }));
    expect(await askAnthropic(fetchFn, stored, request)).toEqual({
      kind: "failure",
      reason: "model_error",
    });
  });

  it("maps a network error to model_error", async () => {
    expect(await askAnthropic(failingFetch(), stored, request)).toEqual({
      kind: "failure",
      reason: "model_error",
    });
  });

  it("maps no answer within CLOUD_CALL_TIMEOUT_MS to timeout", async () => {
    vi.useFakeTimers();
    const pending = askAnthropic(hangingFetch(), stored, request);
    await vi.advanceTimersByTimeAsync(CLOUD_CALL_TIMEOUT_MS);
    expect(await pending).toEqual({ kind: "failure", reason: "timeout" });
  });

  it("refuses a body over RELAY_MAX_ANSWER_BYTES", async () => {
    const { fetchFn } = fakeFetch(
      () =>
        new Response("x".repeat(RELAY_MAX_ANSWER_BYTES + 1), { status: 200 }),
    );
    expect(await askAnthropic(fetchFn, stored, request)).toEqual({
      kind: "failure",
      reason: "refused",
    });
  });

  it("stops reading an endless body once it passes RELAY_MAX_ANSWER_BYTES", async () => {
    const chunk = new Uint8Array(1024);
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const { fetchFn } = fakeFetch(() => new Response(endless, { status: 200 }));
    expect(await askAnthropic(fetchFn, stored, request)).toEqual({
      kind: "failure",
      reason: "refused",
    });
    expect(pulled).toBeLessThan(RELAY_MAX_ANSWER_BYTES + 10 * chunk.byteLength);
  });

  it("accepts a body of exactly RELAY_MAX_ANSWER_BYTES", async () => {
    const body = "x".repeat(RELAY_MAX_ANSWER_BYTES);
    const { fetchFn } = fakeFetch(() => new Response(body, { status: 200 }));
    expect(await askAnthropic(fetchFn, stored, request)).toEqual({
      kind: "answer",
      body,
    });
  });

  it.each([
    ["a string", "hello"],
    ["an array", [{ messages: [] }]],
    ["an object without messages", { model: "claude-test" }],
    ["an object whose messages is not an array", { messages: "hi" }],
    ["null", null],
  ])("refuses a request that is %s", async (_label, badRequest: unknown) => {
    const { fetchFn, calls } = fakeFetch(
      () => new Response("{}", { status: 200 }),
    );
    expect(await askAnthropic(fetchFn, stored, badRequest)).toEqual({
      kind: "failure",
      reason: "refused",
    });
    expect(calls).toHaveLength(0);
  });

  it("forwards a valid body with the keys the worker's messages_payload sends", async () => {
    const valid = {
      model: "claude-test",
      max_tokens: 4096,
      system: "be brief",
      messages: [{ role: "user", content: "hi" }],
      temperature: 0.2,
    };
    const { fetchFn, calls } = fakeFetch(
      () => new Response("{}", { status: 200 }),
    );
    expect(await askAnthropic(fetchFn, stored, valid)).toEqual({
      kind: "answer",
      body: "{}",
    });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["stream true", { ...request, stream: true }],
    ["tools", { ...request, tools: [{ name: "x" }] }],
    ["tool_choice", { ...request, tool_choice: { type: "auto" } }],
    ["metadata", { ...request, metadata: { user_id: "u" } }],
    ["max_tokens 8193", { ...request, max_tokens: 8193 }],
    ["max_tokens 0", { ...request, max_tokens: 0 }],
    ["max_tokens 1.5", { ...request, max_tokens: 1.5 }],
    ["max_tokens as a string", { ...request, max_tokens: "16" }],
    ["no model", { max_tokens: 16, messages: [] }],
    ["an empty model", { ...request, model: "" }],
  ])(
    "refuses a body with %s without calling the origin",
    async (_label, badBody: unknown) => {
      const { fetchFn, calls } = fakeFetch(
        () => new Response("{}", { status: 200 }),
      );
      expect(await askAnthropic(fetchFn, stored, badBody)).toEqual({
        kind: "failure",
        reason: "refused",
      });
      expect(calls).toHaveLength(0);
    },
  );

  it("returns no_key without calling the origin when no key is stored", async () => {
    const { fetchFn, calls } = fakeFetch(
      () => new Response("{}", { status: 200 }),
    );
    expect(await askAnthropic(fetchFn, null, request)).toEqual({
      kind: "failure",
      reason: "no_key",
    });
    expect(
      await askAnthropic(
        fetchFn,
        { apiKey: "", baseUrl: stored.baseUrl },
        request,
      ),
    ).toEqual({
      kind: "failure",
      reason: "no_key",
    });
    expect(calls).toHaveLength(0);
  });

  it("never puts the key text in a failure outcome", async () => {
    const outcomes = [
      await askAnthropic(
        fakeFetch(() => new Response("{}", { status: 401 })).fetchFn,
        stored,
        request,
      ),
      await askAnthropic(failingFetch(), stored, request),
      await askAnthropic(
        fakeFetch(() => new Response("{}", { status: 200 })).fetchFn,
        stored,
        "bad",
      ),
    ];
    expect(JSON.stringify(outcomes)).not.toContain(KEY);
  });
});

/** A provider reply with one text block, so the adapter reads the call as answered. */
const ANTHROPIC_REPLY = JSON.stringify({
  content: [{ type: "text", text: "OK" }],
  usage: { input_tokens: 1, output_tokens: 1 },
});
const OPENAI_REPLY = JSON.stringify({
  choices: [{ message: { content: "OK" } }],
  usage: { prompt_tokens: 1, completion_tokens: 1 },
});

describe("testCloudKey", () => {
  it("returns ok for a one-token Messages call through the anthropic adapter", async () => {
    const { fetchFn, calls } = fakeFetch(() => new Response(ANTHROPIC_REPLY, { status: 200 }));
    expect(await testCloudKey(fetchFn, stored)).toBe("ok");
    expect(calls[0]?.url).toBe("https://api.anthropic.com/v1/messages");
    expect(calls[0]?.init.method).toBe("POST");
    expect(headersOf(calls[0]?.init ?? {})["x-api-key"]).toBe(KEY);
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ model: stored.model, max_tokens: 1 });
  });

  it("calls the chat completions endpoint with a bearer key for the openai kind", async () => {
    const { fetchFn, calls } = fakeFetch(() => new Response(OPENAI_REPLY, { status: 200 }));
    const openai: StoredCloudKey = {
      apiKey: KEY,
      baseUrl: "https://api.openai.com/v1",
      kind: "openai",
      model: "gpt-4o-mini",
    };
    expect(await testCloudKey(fetchFn, openai)).toBe("ok");
    expect(calls[0]?.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(headersOf(calls[0]?.init ?? {}).Authorization).toBe(`Bearer ${KEY}`);
  });

  it("returns model when the provider refuses the model name", async () => {
    const { fetchFn } = fakeFetch(() => new Response("{}", { status: 404 }));
    expect(await testCloudKey(fetchFn, stored)).toBe("model");
  });

  it("returns no_credit for a 402 so the key test names the missing credit", async () => {
    const { fetchFn } = fakeFetch(() => new Response("{}", { status: 402 }));
    expect(await testCloudKey(fetchFn, stored)).toBe("no_credit");
  });

  it("returns auth for 401 and 403", async () => {
    for (const status of [401, 403]) {
      const { fetchFn } = fakeFetch(() => new Response("{}", { status }));
      expect(await testCloudKey(fetchFn, stored)).toBe("auth");
    }
  });

  it("returns unreachable for other statuses and network errors", async () => {
    const { fetchFn } = fakeFetch(() => new Response("{}", { status: 503 }));
    expect(await testCloudKey(fetchFn, stored)).toBe("unreachable");
    expect(await testCloudKey(failingFetch(), stored)).toBe("unreachable");
  });

  it("returns auth without calling the origin when the key is empty", async () => {
    const { fetchFn, calls } = fakeFetch(
      () => new Response("{}", { status: 200 }),
    );
    expect(
      await testCloudKey(fetchFn, { ...stored, apiKey: "" }),
    ).toBe("auth");
    expect(calls).toHaveLength(0);
  });

  it("calls a keyless loopback openai server without an Authorization header", async () => {
    const { fetchFn, calls } = fakeFetch(() => new Response(OPENAI_REPLY, { status: 200 }));
    const keyless: StoredCloudKey = {
      apiKey: "",
      baseUrl: "http://127.0.0.1:11434/v1",
      kind: "openai",
      model: "local-model",
    };
    expect(await testCloudKey(fetchFn, keyless)).toBe("ok");
    expect(calls).toHaveLength(1);
    expect(headersOf(calls[0]?.init ?? {}).Authorization).toBeUndefined();
  });

  it("never puts the key text in its result", async () => {
    const result = await testCloudKey(failingFetch(), stored);
    expect(result).not.toContain(KEY);
  });
});
