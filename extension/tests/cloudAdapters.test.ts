// @ts-nocheck
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { adaptersByKind, type AdapterConfig, type AdapterOutcome, type CloudFetch } from "../src/cloudAdapters";
import { RELAY_MAX_ANSWER_BYTES } from "../src/config";
import { isRecord, parseNeutralRequest, type NeutralRequest } from "../src/neutral";

const FIXTURE_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/ollama");
const GOLDEN_PATH = join(FIXTURE_DIR, "adapter_results.json");
const SAMPLE_NAMES = [
  "chat_reasoning_fenced_json_kata_l",
  "chat_truncated_finish_length_kata_l",
  "classify_reasoning_fenced_json_kata_m",
  "model_not_found",
] as const;

const KEY = "sk-test-SECRETVALUE1234";
const ANTHROPIC_CONFIG: AdapterConfig = {
  baseUrl: "https://api.anthropic.com",
  model: "claude-test",
  key: KEY,
};
const OPENAI_CONFIG: AdapterConfig = {
  baseUrl: "https://llm.example.test/v1",
  model: "gpt-test",
  key: KEY,
};
const PNG_IMAGE = { media_type: "image/png", base64: "iVBORw0KGgo=" };

type Recorded = { url: string; init: RequestInit };

function makeRequest(overrides: Partial<NeutralRequest> = {}): NeutralRequest {
  return {
    v: 2,
    target: "cloud",
    task_class: "tag",
    system: "SYSTEM TEXT",
    user: "USER TEXT",
    images: [],
    temperature: null,
    max_tokens: 64,
    ...overrides,
  };
}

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

function failingFetch(): CloudFetch {
  return async () => {
    throw new TypeError("network down");
  };
}

function firstCall(calls: Recorded[]): Recorded {
  const call = calls[0];
  if (call === undefined) throw new Error("fetch was not called");
  return call;
}

function bodyOf(call: Recorded): Record<string, unknown> {
  const parsed: unknown = JSON.parse(String(call.init.body));
  if (!isRecord(parsed)) throw new Error("request body is not a JSON object");
  return parsed;
}

function headersOf(call: Recorded): Record<string, string> {
  return call.init.headers as Record<string, string>;
}

function jsonResponse(payload: unknown, status = 200): () => Response {
  return () => new Response(JSON.stringify(payload), { status });
}

const anthropicOkReply = {
  content: [{ type: "text", text: '{"category":"ops","topic":"deploys"}' }],
  usage: { input_tokens: 11, output_tokens: 7 },
};
const openaiOkReply = {
  choices: [
    {
      message: {
        role: "assistant",
        content: '{"category":"ops","topic":"deploys"}',
      },
    },
  ],
  usage: { prompt_tokens: 11, completion_tokens: 7 },
};

describe("parseNeutralRequest", () => {
  it("accepts a well-formed v2 request and drops unknown keys", () => {
    const text = JSON.stringify({ ...makeRequest(), extra: true });
    expect(parseNeutralRequest(text)).toEqual(makeRequest());
  });

  it("rejects a request whose v is not 2", () => {
    expect(parseNeutralRequest(JSON.stringify({ ...makeRequest(), v: 1 }))).toBeNull();
  });

  it("rejects a target other than local or cloud", () => {
    expect(parseNeutralRequest(JSON.stringify({ ...makeRequest(), target: "relay" }))).toBeNull();
  });

  it("rejects a field of the wrong type", () => {
    expect(parseNeutralRequest(JSON.stringify({ ...makeRequest(), max_tokens: "64" }))).toBeNull();
  });

  it("rejects text that is not JSON", () => {
    expect(parseNeutralRequest("not json")).toBeNull();
  });
});

describe("anthropic adapter", () => {
  const adapter = adaptersByKind.anthropic;

  it("posts to the messages endpoint with the key in headers", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(anthropicOkReply));
    await adapter.call(makeRequest(), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(calls).toHaveLength(1);
    const call = firstCall(calls);
    expect(call.url).toBe("https://api.anthropic.com/v1/messages");
    expect(call.init.method).toBe("POST");
    expect(headersOf(call)).toEqual({
      "x-api-key": KEY,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
      "Content-Type": "application/json",
    });
  });

  it("builds the Messages body with system, max_tokens and no temperature when null", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(anthropicOkReply));
    await adapter.call(makeRequest(), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(bodyOf(firstCall(calls))).toEqual({
      model: "claude-test",
      max_tokens: 64,
      system: "SYSTEM TEXT",
      messages: [{ role: "user", content: [{ type: "text", text: "USER TEXT" }] }],
    });
  });

  it("sends temperature when the request sets one", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(anthropicOkReply));
    await adapter.call(makeRequest({ temperature: 0.2 }), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(bodyOf(firstCall(calls))["temperature"]).toBe(0.2);
  });

  it("puts image blocks before the text block", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(anthropicOkReply));
    const request = makeRequest({ images: [PNG_IMAGE] });
    await adapter.call(request, ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(bodyOf(firstCall(calls))["messages"]).toEqual([
      {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: "image/png",
              data: "iVBORw0KGgo=",
            },
          },
          { type: "text", text: "USER TEXT" },
        ],
      },
    ]);
  });

  it("returns the joined text and the usage", async () => {
    const { fetchFn } = fakeFetch(jsonResponse(anthropicOkReply));
    const outcome = await adapter.call(makeRequest(), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({
      kind: "ok",
      text: '{"category":"ops","topic":"deploys"}',
      usage: { input_tokens: 11, output_tokens: 7, model: "claude-test" },
    });
  });

  it("ignores limitField and sends max_tokens", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(anthropicOkReply));
    await adapter.call(makeRequest(), { ...ANTHROPIC_CONFIG, limitField: "max_completion_tokens" }, fetchFn, new AbortController().signal);
    const body = bodyOf(firstCall(calls));
    expect(body.max_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_completion_tokens");
  });

  it("maps 401 to auth", async () => {
    const { fetchFn } = fakeFetch(() => new Response("denied", { status: 401 }));
    const outcome = await adapter.call(makeRequest(), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "auth", status: 401 });
  });

  it("refuses a body over RELAY_MAX_ANSWER_BYTES", async () => {
    const { fetchFn } = fakeFetch(() => new Response("x".repeat(RELAY_MAX_ANSWER_BYTES + 1), { status: 200 }));
    const outcome = await adapter.call(makeRequest(), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "refused", status: 200 });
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
    const outcome = await adapter.call(makeRequest(), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "refused", status: 200 });
    expect(pulled).toBeLessThan(RELAY_MAX_ANSWER_BYTES + 10 * chunk.byteLength);
  });

  it("accepts a body of exactly RELAY_MAX_ANSWER_BYTES", async () => {
    const overhead = JSON.stringify({ content: [{ type: "text", text: "" }] }).length;
    const body = JSON.stringify({ content: [{ type: "text", text: "x".repeat(RELAY_MAX_ANSWER_BYTES - overhead) }] });
    expect(body.length).toBe(RELAY_MAX_ANSWER_BYTES);
    const { fetchFn } = fakeFetch(() => new Response(body, { status: 200 }));
    const outcome = await adapter.call(makeRequest(), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome.kind).toBe("ok");
  });

  it("retries once without temperature when the model refuses it", async () => {
    let n = 0;
    const bodies: string[] = [];
    const fetchFn: CloudFetch = async (_url, init) => {
      bodies.push(String(init.body));
      n += 1;
      if (n === 1) return new Response('{"error":{"message":"`temperature` is deprecated for this model."}}', { status: 400 });
      return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 });
    };
    const outcome = await adapter.call(makeRequest({ temperature: 0 }), { ...ANTHROPIC_CONFIG, model: "claude-retry-test" }, fetchFn, new AbortController().signal);
    expect(outcome.kind).toBe("ok");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain("temperature");
    expect(bodies[1]).not.toContain("temperature");
  });

  it("remembers a model that refuses temperature: the next call sends one request", async () => {
    const config = { ...ANTHROPIC_CONFIG, model: "claude-remember-test" };
    let n = 0;
    const bodies: string[] = [];
    const fetchFn: CloudFetch = async (_url, init) => {
      bodies.push(String(init.body));
      n += 1;
      if (n === 1) return new Response('{"error":{"message":"`temperature` is deprecated"}}', { status: 400 });
      return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 });
    };
    const signal = new AbortController().signal;
    await adapter.call(makeRequest({ temperature: 0 }), config, fetchFn, signal);
    await adapter.call(makeRequest({ temperature: 0 }), config, fetchFn, signal);
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).not.toContain("temperature");
  });

  it("does not retry a 400 that is not about temperature", async () => {
    let n = 0;
    const fetchFn: CloudFetch = async () => {
      n += 1;
      return new Response('{"error":{"message":"bad model"}}', { status: 400 });
    };
    const outcome = await adapter.call(makeRequest({ temperature: 0 }), { ...ANTHROPIC_CONFIG, model: "claude-other400-test" }, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "model_rejected", status: 400 });
    expect(n).toBe(1);
  });

  it("gives model_rejected when the retry fails too", async () => {
    let n = 0;
    const fetchFn: CloudFetch = async () => {
      n += 1;
      return new Response('{"error":{"message":"temperature bad"}}', { status: 400 });
    };
    const outcome = await adapter.call(makeRequest({ temperature: 0 }), { ...ANTHROPIC_CONFIG, model: "claude-retryfail-test" }, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "model_rejected", status: 400 });
    expect(n).toBe(2);
  });

  it("maps empty content to model_error", async () => {
    const { fetchFn } = fakeFetch(jsonResponse({ content: [] }));
    const outcome = await adapter.call(makeRequest(), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "model_error", status: 200 });
  });

  it("maps a thrown fetch to model_error while the signal is live", async () => {
    const outcome = await adapter.call(makeRequest(), ANTHROPIC_CONFIG, failingFetch(), new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "model_error", connectionDropped: true });
  });

  it("maps a thrown fetch to timeout once the signal aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = await adapter.call(makeRequest(), ANTHROPIC_CONFIG, failingFetch(), controller.signal);
    expect(outcome).toEqual({ kind: "failure", reason: "timeout" });
  });

  it("never returns the key in the outcome", async () => {
    const { fetchFn } = fakeFetch(jsonResponse(anthropicOkReply));
    const outcome = await adapter.call(makeRequest(), ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(JSON.stringify(outcome)).not.toContain(KEY);
  });
});

describe("openai adapter", () => {
  const adapter = adaptersByKind.openai;

  it("posts to chat/completions with a Bearer header when a key is set", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(openaiOkReply));
    await adapter.call(makeRequest(), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    const call = firstCall(calls);
    expect(call.url).toBe("https://llm.example.test/v1/chat/completions");
    expect(call.init.method).toBe("POST");
    expect(headersOf(call)).toEqual({
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
    });
  });

  it("sends no Authorization header when no key is set", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(openaiOkReply));
    await adapter.call(makeRequest(), { ...OPENAI_CONFIG, key: "" }, fetchFn, new AbortController().signal);
    expect(headersOf(firstCall(calls))).toEqual({
      "Content-Type": "application/json",
    });
  });

  it("sends the limit as max_completion_tokens when the config names it", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(openaiOkReply));
    await adapter.call(makeRequest(), { ...OPENAI_CONFIG, limitField: "max_completion_tokens" }, fetchFn, new AbortController().signal);
    const body = bodyOf(firstCall(calls));
    expect(body.max_completion_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_tokens");
  });

  it("flags limitFieldRejected when a 400 names max_completion_tokens", async () => {
    const { fetchFn } = fakeFetch(() => new Response('{"error":{"message":"Unsupported parameter: max_completion_tokens"}}', { status: 400 }));
    const outcome = await adapter.call(makeRequest(), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "model_rejected", status: 400, limitFieldRejected: true });
  });

  it("does not flag limitFieldRejected on a 400 that does not name the limit field", async () => {
    const { fetchFn } = fakeFetch(() => new Response('{"error":{"message":"bad model"}}', { status: 400 }));
    const outcome = await adapter.call(makeRequest(), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "model_rejected", status: 400 });
  });

  it("builds system and user messages with max_tokens and no temperature when null", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(openaiOkReply));
    await adapter.call(makeRequest(), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(bodyOf(firstCall(calls))).toEqual({
      model: "gpt-test",
      messages: [
        { role: "system", content: "SYSTEM TEXT" },
        { role: "user", content: "USER TEXT" },
      ],
      max_tokens: 64,
    });
  });

  it("sends temperature when the request sets one", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(openaiOkReply));
    await adapter.call(makeRequest({ temperature: 0 }), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(bodyOf(firstCall(calls))["temperature"]).toBe(0);
  });

  it("sends images as image_url data: URLs before the text", async () => {
    const { fetchFn, calls } = fakeFetch(jsonResponse(openaiOkReply));
    await adapter.call(makeRequest({ images: [PNG_IMAGE] }), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(bodyOf(firstCall(calls))["messages"]).toEqual([
      { role: "system", content: "SYSTEM TEXT" },
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: "data:image/png;base64,iVBORw0KGgo=" },
          },
          { type: "text", text: "USER TEXT" },
        ],
      },
    ]);
  });

  it("returns the message content and usage from prompt and completion tokens", async () => {
    const { fetchFn } = fakeFetch(jsonResponse(openaiOkReply));
    const outcome = await adapter.call(makeRequest(), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({
      kind: "ok",
      text: '{"category":"ops","topic":"deploys"}',
      usage: { input_tokens: 11, output_tokens: 7, model: "gpt-test" },
    });
  });

  it("maps 401 to auth", async () => {
    const { fetchFn } = fakeFetch(() => new Response("denied", { status: 401 }));
    const outcome = await adapter.call(makeRequest(), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "auth", status: 401 });
  });

  it("maps empty content to model_error", async () => {
    const { fetchFn } = fakeFetch(jsonResponse({ choices: [{ message: { content: "" } }] }));
    const outcome = await adapter.call(makeRequest(), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "model_error", status: 200 });
  });

  it("maps a thrown fetch to model_error while the signal is live", async () => {
    const outcome = await adapter.call(makeRequest(), OPENAI_CONFIG, failingFetch(), new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "model_error", connectionDropped: true });
  });

  it("maps a thrown fetch to timeout once the signal aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = await adapter.call(makeRequest(), OPENAI_CONFIG, failingFetch(), controller.signal);
    expect(outcome).toEqual({ kind: "failure", reason: "timeout" });
  });

  it("never returns the key in the outcome", async () => {
    const { fetchFn } = fakeFetch(jsonResponse(openaiOkReply));
    const outcome = await adapter.call(makeRequest(), OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(JSON.stringify(outcome)).not.toContain(KEY);
  });
});

/** Parses one saved sample: its HTTP status and its body. */
function readSample(name: string): { status: number; body: unknown } {
  const parsed: unknown = JSON.parse(readFileSync(join(FIXTURE_DIR, `${name}.json`), "utf8"));
  if (!isRecord(parsed) || typeof parsed.status !== "number") throw new Error(`sample ${name} has no status`);
  return { status: parsed.status, body: parsed.body };
}

/** Pushes every saved sample through the openai adapter, keyed by sample name. */
async function sampleOutcomes(): Promise<Record<string, AdapterOutcome>> {
  const entries = await Promise.all(
    SAMPLE_NAMES.map(async (name) => {
      const sample = readSample(name);
      const { fetchFn } = fakeFetch(jsonResponse(sample.body, sample.status));
      const outcome = await adaptersByKind.openai.call(makeRequest(), OPENAI_CONFIG, fetchFn, new AbortController().signal);
      return [name, outcome] as const;
    }),
  );
  return Object.fromEntries(entries);
}

function firstContent(body: unknown): string {
  const choices = isRecord(body) && Array.isArray(body.choices) ? body.choices : [];
  const message: unknown = isRecord(choices[0]) ? choices[0].message : undefined;
  if (!isRecord(message) || typeof message.content !== "string") throw new Error("sample has no message content");
  return message.content;
}

describe("openai adapter on saved model server samples", () => {
  it("returns the kata-l answer with the response model in usage", async () => {
    const outcomes = await sampleOutcomes();
    expect(outcomes["chat_reasoning_fenced_json_kata_l"]).toMatchObject({
      kind: "ok",
      text: firstContent(readSample("chat_reasoning_fenced_json_kata_l").body),
      usage: { model: "kata-l:latest" },
    });
  });

  it("returns the kata-m answer with the response model in usage", async () => {
    const outcomes = await sampleOutcomes();
    expect(outcomes["classify_reasoning_fenced_json_kata_m"]).toMatchObject({
      kind: "ok",
      usage: { model: "kata-m:latest" },
    });
  });

  it("keeps the truncated answer's content as an ok outcome", async () => {
    const outcomes = await sampleOutcomes();
    expect(outcomes["chat_truncated_finish_length_kata_l"]).toMatchObject({
      kind: "ok",
      text: firstContent(readSample("chat_truncated_finish_length_kata_l").body),
    });
  });

  it("maps the 404 sample to model_not_found", async () => {
    const outcomes = await sampleOutcomes();
    expect(outcomes["model_not_found"]).toEqual({ kind: "failure", reason: "model_not_found", status: 404 });
  });

  it("matches the golden results file; UPDATE_GOLDEN=1 rewrites it", async () => {
    const okOnly = Object.fromEntries(Object.entries(await sampleOutcomes()).filter(([, outcome]) => outcome.kind === "ok"));
    if (process.env.UPDATE_GOLDEN === "1") {
      writeFileSync(GOLDEN_PATH, `${JSON.stringify(okOnly, null, 2)}\n`);
    } else {
      const golden: unknown = JSON.parse(readFileSync(GOLDEN_PATH, "utf8"));
      expect(golden).toEqual(okOnly);
    }
  });
});

/** Each failing reply, the reason its status or body names, and the body the provider sent. */
const REASON_CASES = [
  { name: "gives no_credit for 402", status: 402, body: "payment required", reason: "no_credit" },
  { name: "gives no_credit for a 400 with a low credit balance", status: 400, body: "Your credit balance is too low", reason: "no_credit" },
  { name: "gives no_credit for a 429 with insufficient_quota", status: 429, body: '{"code":"insufficient_quota"}', reason: "no_credit" },
  { name: "gives auth for 401", status: 401, body: "denied", reason: "auth" },
  { name: "gives auth for 403", status: 403, body: "denied", reason: "auth" },
  { name: "gives model_not_found for 404", status: 404, body: "no such model", reason: "model_not_found" },
  { name: "gives model_not_found for a 400 with model_not_found", status: 400, body: '{"type":"model_not_found"}', reason: "model_not_found" },
  { name: "gives model_not_found for a 400 that is not a valid model", status: 400, body: "not a valid model id", reason: "model_not_found" },
  { name: "gives too_large for 413", status: 413, body: "too big", reason: "too_large" },
  { name: "gives too_large for a 400 with prompt is too long", status: 400, body: "prompt is too long: 300 tokens", reason: "too_large" },
  { name: "gives too_large for a 400 with context_length_exceeded", status: 400, body: '{"code":"context_length_exceeded"}', reason: "too_large" },
  { name: "gives model_rejected for another 400", status: 400, body: "bad request", reason: "model_rejected" },
  { name: "gives model_error for a plain 429", status: 429, body: "slow down", reason: "model_error" },
] as const;

describe.each([
  ["anthropic", adaptersByKind.anthropic, ANTHROPIC_CONFIG],
  ["openai", adaptersByKind.openai, OPENAI_CONFIG],
])("%s adapter failure reasons", (_name, adapter, config) => {
  it.each(REASON_CASES)("$name", async ({ status, body, reason }) => {
    const { fetchFn } = fakeFetch(() => new Response(body, { status }));
    const outcome = await adapter.call(makeRequest(), config, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason, status });
  });

  it("keeps the provider body text out of the outcome", async () => {
    const secret = "SECRET PROVIDER SENTENCE";
    const { fetchFn } = fakeFetch(() => new Response(`credit balance is too low. ${secret}`, { status: 400 }));
    const outcome = await adapter.call(makeRequest(), config, fetchFn, new AbortController().signal);
    expect(outcome).toEqual({ kind: "failure", reason: "no_credit", status: 400 });
    expect(JSON.stringify(outcome)).not.toContain(secret);
  });
});
