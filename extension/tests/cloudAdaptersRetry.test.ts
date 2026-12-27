import { describe, expect, it } from "vitest";
import {
  adaptersByKind,
  type AdapterConfig,
  type AdapterOutcome,
} from "../src/cloudAdapters";
import type { CloudFetch } from "../src/cloudCall";
import type { NeutralRequest } from "../src/neutral";

const ANTHROPIC_CONFIG: AdapterConfig = {
  baseUrl: "https://api.anthropic.com",
  model: "claude-retry-test",
  key: "k",
};
const OPENAI_CONFIG: AdapterConfig = {
  baseUrl: "https://llm.example.test/v1",
  model: "gpt-retry-test",
  key: "k",
};
const BACKOFF_MS = 1500;

const REQUEST: NeutralRequest = {
  v: 2,
  target: "cloud",
  task_class: "tag",
  system: "SYSTEM TEXT",
  user: "USER TEXT",
  images: [],
  temperature: 0.2,
  max_tokens: 64,
};

const anthropicOkReply = {
  content: [{ type: "text", text: "answer" }],
  usage: { input_tokens: 1, output_tokens: 1 },
};
const openaiOkReply = {
  choices: [{ message: { content: "answer" } }],
  usage: { prompt_tokens: 1, completion_tokens: 1 },
};

type Recorded = { url: string; body: Record<string, unknown> };

/** Fake fetch that answers each call with the next scripted reply and records the request body. */
function scriptedFetch(replies: readonly (() => Response)[]): {
  fetchFn: CloudFetch;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fetchFn: CloudFetch = async (url, init) => {
    calls.push({
      url,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    });
    const reply = replies[calls.length - 1];
    if (reply === undefined)
      throw new Error("fetch called more times than scripted");
    return reply();
  };
  return { fetchFn, calls };
}

function jsonReply(payload: unknown, status = 200): () => Response {
  return () => new Response(JSON.stringify(payload), { status });
}

/** Fake sleep that records each requested wait and returns at once. */
function recordingSleep(): {
  sleep: (ms: number) => Promise<void>;
  waits: number[];
} {
  const waits: number[] = [];
  return {
    sleep: async (ms) => {
      waits.push(ms);
    },
    waits,
  };
}

function liveSignal(): AbortSignal {
  return new AbortController().signal;
}

describe("cloud adapter retry skips a 429 that names a credit marker", () => {
  it("does not retry a 429 with insufficient_quota and gives no_credit", async () => {
    const { fetchFn, calls } = scriptedFetch([
      () => new Response('{"code":"insufficient_quota"}', { status: 429 }),
      jsonReply(anthropicOkReply),
    ]);
    const { sleep, waits } = recordingSleep();
    const outcome = await adaptersByKind.anthropic.call(
      REQUEST,
      ANTHROPIC_CONFIG,
      fetchFn,
      liveSignal(),
      { retry: { backoffMs: BACKOFF_MS }, sleep },
    );
    expect(outcome).toEqual({ kind: "failure", reason: "no_credit", status: 429 });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });
});

describe("cloud adapter retry on 429 and 5xx", () => {
  it("retries once after a 429 and returns the answer from the second reply", async () => {
    const { fetchFn, calls } = scriptedFetch([
      jsonReply({}, 429),
      jsonReply(anthropicOkReply),
    ]);
    const { sleep, waits } = recordingSleep();
    const outcome = await adaptersByKind.anthropic.call(
      REQUEST,
      ANTHROPIC_CONFIG,
      fetchFn,
      liveSignal(),
      {
        retry: { backoffMs: BACKOFF_MS },
        sleep,
      },
    );
    expect(outcome).toEqual({
      kind: "ok",
      text: "answer",
      usage: { input_tokens: 1, output_tokens: 1, model: "claude-retry-test" },
    });
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([BACKOFF_MS]);
  });

  it("gives a failure with status 500 after exactly two fetches when the retry also fails", async () => {
    const { fetchFn, calls } = scriptedFetch([
      jsonReply({}, 500),
      jsonReply({}, 500),
    ]);
    const { sleep, waits } = recordingSleep();
    const outcome = await adaptersByKind.openai.call(
      REQUEST,
      OPENAI_CONFIG,
      fetchFn,
      liveSignal(),
      {
        retry: { backoffMs: BACKOFF_MS },
        sleep,
      },
    );
    expect(outcome).toEqual({
      kind: "failure",
      reason: "model_error",
      status: 500,
    });
    expect(calls).toHaveLength(2);
    expect(waits).toEqual([BACKOFF_MS]);
  });

  it("does not retry a 400 reply", async () => {
    const { fetchFn, calls } = scriptedFetch([
      jsonReply({ error: "bad" }, 400),
    ]);
    const { sleep, waits } = recordingSleep();
    const outcome = await adaptersByKind.openai.call(
      REQUEST,
      OPENAI_CONFIG,
      fetchFn,
      liveSignal(),
      {
        retry: { backoffMs: BACKOFF_MS },
        sleep,
      },
    );
    expect(outcome).toEqual({
      kind: "failure",
      reason: "model_rejected",
      status: 400,
    });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it("does not retry when the signal is already aborted", async () => {
    const controller = new AbortController();
    const { fetchFn, calls } = scriptedFetch([
      () => {
        controller.abort();
        return new Response("{}", { status: 503 });
      },
    ]);
    const { sleep, waits } = recordingSleep();
    const outcome: AdapterOutcome = await adaptersByKind.openai.call(
      REQUEST,
      OPENAI_CONFIG,
      fetchFn,
      controller.signal,
      { retry: { backoffMs: BACKOFF_MS }, sleep },
    );
    expect(outcome).toEqual({
      kind: "failure",
      reason: "model_error",
      status: 503,
    });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it("does not retry when the signal aborts during the backoff", async () => {
    const controller = new AbortController();
    const { fetchFn, calls } = scriptedFetch([
      jsonReply({}, 500),
      jsonReply(openaiOkReply),
    ]);
    const waits: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms);
      controller.abort();
    };
    const outcome = await adaptersByKind.openai.call(
      REQUEST,
      OPENAI_CONFIG,
      fetchFn,
      controller.signal,
      { retry: { backoffMs: BACKOFF_MS }, sleep },
    );
    expect(outcome).toEqual({
      kind: "failure",
      reason: "model_error",
      status: 500,
    });
    expect(calls).toHaveLength(1);
    expect(waits).toEqual([BACKOFF_MS]);
  });

  it("does not retry when no retry option is passed", async () => {
    const { fetchFn, calls } = scriptedFetch([
      jsonReply({}, 429),
      jsonReply(openaiOkReply),
    ]);
    const outcome = await adaptersByKind.openai.call(
      REQUEST,
      OPENAI_CONFIG,
      fetchFn,
      liveSignal(),
    );
    expect(outcome).toEqual({
      kind: "failure",
      reason: "model_error",
      status: 429,
    });
    expect(calls).toHaveLength(1);
  });
});

describe("cloud adapter omitTemperature and failure status", () => {
  it("leaves temperature out of the anthropic body", async () => {
    const { fetchFn, calls } = scriptedFetch([jsonReply(anthropicOkReply)]);
    await adaptersByKind.anthropic.call(
      REQUEST,
      ANTHROPIC_CONFIG,
      fetchFn,
      liveSignal(),
      { omitTemperature: true },
    );
    expect(calls[0]?.body).not.toHaveProperty("temperature");
  });

  it("leaves temperature out of the openai body", async () => {
    const { fetchFn, calls } = scriptedFetch([jsonReply(openaiOkReply)]);
    await adaptersByKind.openai.call(
      REQUEST,
      OPENAI_CONFIG,
      fetchFn,
      liveSignal(),
      { omitTemperature: true },
    );
    expect(calls[0]?.body).not.toHaveProperty("temperature");
  });

  it("keeps temperature in the body when no option is passed", async () => {
    const { fetchFn, calls } = scriptedFetch([jsonReply(openaiOkReply)]);
    await adaptersByKind.openai.call(
      REQUEST,
      OPENAI_CONFIG,
      fetchFn,
      liveSignal(),
    );
    expect(calls[0]?.body).toHaveProperty("temperature", 0.2);
  });

  it("gives a local 503 failure the status 503", async () => {
    const { fetchFn } = scriptedFetch([jsonReply({}, 503)]);
    const outcome = await adaptersByKind.openai.call(
      REQUEST,
      OPENAI_CONFIG,
      fetchFn,
      liveSignal(),
    );
    expect(outcome).toEqual({
      kind: "failure",
      reason: "model_error",
      status: 503,
    });
  });
});
