import { ANTHROPIC_API_VERSION, RELAY_MAX_ANSWER_BYTES } from "./config";
import type { CloudFetch } from "./cloudCall";
import { isRecord, type CloudKind, type NeutralRequest, type NeutralUsage } from "./neutral";

export type AdapterFailureReason = "model_error" | "timeout" | "refused" | "auth" | "model_rejected";

/**
 * A failure. connectionDropped is set only when the fetch or the body read threw while the signal was
 * not aborted: the server refused or dropped the connection, so the same call may succeed on a retry.
 */
export type AdapterOutcome =
  | { kind: "ok"; text: string; usage: NeutralUsage | null }
  | { kind: "failure"; reason: AdapterFailureReason; connectionDropped?: true };

/** What an adapter needs to reach its provider. The key goes into request headers only. */
export type AdapterConfig = { baseUrl: string; model: string; key: string };

/** One cloud wire protocol: turns a neutral request into a provider call and back. */
export interface CloudAdapter {
  call(
    request: NeutralRequest,
    config: AdapterConfig,
    fetchFn: CloudFetch,
    signal: AbortSignal,
  ): Promise<AdapterOutcome>;
}

type Posted =
  | { kind: "body"; text: string }
  | { kind: "failure"; reason: AdapterFailureReason; temperatureRejected?: boolean; connectionDropped?: true };

/** A 400 reply whose body contains this text says the model refuses the temperature field. */
const TEMPERATURE_REJECTED_MARKER = "temperature";
const BAD_REQUEST_STATUS = 400;

/** Models that answered 400 about temperature: later calls leave the field out. Lives while the worker lives. */
const modelsRefusingTemperature = new Set<string>();

const STATUS_REASONS: ReadonlyMap<number, AdapterFailureReason> = new Map<number, AdapterFailureReason>([
  [401, "auth"],
  [403, "auth"],
  [400, "model_rejected"],
  [404, "model_rejected"],
]);

/**
 * Reads the body as text, stopping at RELAY_MAX_ANSWER_BYTES. Returns null when the body is over
 * the cap; the reader is cancelled then, so an endless stream is not read further.
 */
export async function readCapped(response: Response): Promise<string | null> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let next = await reader.read();
  while (!next.done) {
    total += next.value.byteLength;
    if (total > RELAY_MAX_ANSWER_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(next.value);
    next = await reader.read();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * POSTs the JSON payload and returns the raw body text. A thrown fetch or read is timeout when the
 * signal aborted, else model_error with connectionDropped set. Status 401/403 is auth, 400/404
 * model_rejected, other non-ok model_error, and a body over the cap refused.
 */
async function post(
  fetchFn: CloudFetch,
  url: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Posted> {
  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      redirect: "error",
      signal,
    });
    const statusReason = STATUS_REASONS.get(response.status);
    if (statusReason !== undefined) {
      if (response.status !== BAD_REQUEST_STATUS) return { kind: "failure", reason: statusReason };
      const errorText = await readCapped(response).catch(() => null);
      const rejected = errorText !== null && errorText.includes(TEMPERATURE_REJECTED_MARKER);
      return { kind: "failure", reason: statusReason, temperatureRejected: rejected };
    }
    if (!response.ok) return { kind: "failure", reason: "model_error" };
    const text = await readCapped(response);
    if (text === null) return { kind: "failure", reason: "refused" };
    return { kind: "body", text };
  } catch {
    if (signal.aborted) return { kind: "failure", reason: "timeout" };
    return { kind: "failure", reason: "model_error", connectionDropped: true };
  }
}

/** The adapter outcome of a failed post; the connection-level flag is kept only when set. */
function failedOutcome(posted: Extract<Posted, { kind: "failure" }>): AdapterOutcome {
  if (posted.connectionDropped === true) return { kind: "failure", reason: posted.reason, connectionDropped: true };
  return { kind: "failure", reason: posted.reason };
}

/** Parses a reply text as a JSON object; null when it is not valid JSON or not an object. */
function parseJsonObject(text: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  return isRecord(parsed) ? parsed : null;
}

/** Longest model name a usage record keeps; a longer name is cut to this many characters. */
const USAGE_MODEL_MAX_CHARS = 100;

/**
 * Token counts under the provider's key names, with the model that answered: the reply's model field,
 * else the requested model. Null when either count is missing.
 */
function numericUsage(
  reply: Record<string, unknown>,
  inputKey: string,
  outputKey: string,
  requestedModel: string,
): NeutralUsage | null {
  const usage = reply.usage;
  if (!isRecord(usage)) return null;
  const input = usage[inputKey];
  const output = usage[outputKey];
  if (typeof input !== "number" || typeof output !== "number") return null;
  const reported = reply.model;
  const model = typeof reported === "string" && reported !== "" ? reported : requestedModel;
  return { input_tokens: input, output_tokens: output, model: model.slice(0, USAGE_MODEL_MAX_CHARS) };
}

function isTextBlock(block: unknown): block is { type: "text"; text: string } {
  return isRecord(block) && block.type === "text" && typeof block.text === "string";
}

/** The temperature key, present only when the request sets one. */
function temperatureField(request: NeutralRequest): Record<string, number> {
  return request.temperature === null ? {} : { temperature: request.temperature };
}

/** Anthropic Messages body: images come before the text in the user turn. */
function anthropicBody(request: NeutralRequest, model: string): Record<string, unknown> {
  const imageBlocks = request.images.map((image) => ({
    type: "image",
    source: {
      type: "base64",
      media_type: image.media_type,
      data: image.base64,
    },
  }));
  return {
    model,
    max_tokens: request.max_tokens,
    system: request.system,
    messages: [
      {
        role: "user",
        content: [...imageBlocks, { type: "text", text: request.user }],
      },
    ],
    ...temperatureField(request),
  };
}

function parseAnthropicReply(text: string, requestedModel: string): AdapterOutcome {
  const reply = parseJsonObject(text);
  if (reply === null || !Array.isArray(reply.content)) return { kind: "failure", reason: "model_error" };
  const replyText = reply.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join("");
  if (replyText === "") return { kind: "failure", reason: "model_error" };
  return {
    kind: "ok",
    text: replyText,
    usage: numericUsage(reply, "input_tokens", "output_tokens", requestedModel),
  };
}

const anthropicAdapter: CloudAdapter = {
  async call(request, config, fetchFn, signal) {
    const headers: Record<string, string> = {
      "x-api-key": config.key,
      "anthropic-version": ANTHROPIC_API_VERSION,
      "anthropic-dangerous-direct-browser-access": "true",
      "Content-Type": "application/json",
    };
    const url = `${config.baseUrl}/v1/messages`;
    const first = modelsRefusingTemperature.has(config.model) ? { ...request, temperature: null } : request;
    let posted = await post(fetchFn, url, headers, anthropicBody(first, config.model), signal);
    if (posted.kind === "failure" && posted.temperatureRejected === true && first.temperature !== null) {
      // Newer models refuse the temperature field: remember that, and ask once more without it.
      modelsRefusingTemperature.add(config.model);
      posted = await post(fetchFn, url, headers, anthropicBody({ ...request, temperature: null }, config.model), signal);
    }
    if (posted.kind === "failure") return failedOutcome(posted);
    return parseAnthropicReply(posted.text, config.model);
  },
};

/** OpenAI Chat Completions body: an image is an image_url data: URL, placed before the text. */
function openaiBody(request: NeutralRequest, model: string): Record<string, unknown> {
  const userContent =
    request.images.length === 0
      ? request.user
      : [
          ...request.images.map((image) => ({
            type: "image_url",
            image_url: {
              url: `data:${image.media_type};base64,${image.base64}`,
            },
          })),
          { type: "text", text: request.user },
        ];
  return {
    model,
    messages: [
      { role: "system", content: request.system },
      { role: "user", content: userContent },
    ],
    max_tokens: request.max_tokens,
    ...temperatureField(request),
  };
}

function parseOpenAiReply(text: string, requestedModel: string): AdapterOutcome {
  const reply = parseJsonObject(text);
  if (reply === null || !Array.isArray(reply.choices)) return { kind: "failure", reason: "model_error" };
  const first: unknown = reply.choices[0];
  const message = isRecord(first) ? first.message : undefined;
  if (!isRecord(message) || typeof message.content !== "string" || message.content === "") {
    return { kind: "failure", reason: "model_error" };
  }
  return {
    kind: "ok",
    text: message.content,
    usage: numericUsage(reply, "prompt_tokens", "completion_tokens", requestedModel),
  };
}

const openaiAdapter: CloudAdapter = {
  async call(request, config, fetchFn, signal) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(config.key === "" ? {} : { Authorization: `Bearer ${config.key}` }),
    };
    const posted = await post(
      fetchFn,
      `${config.baseUrl}/chat/completions`,
      headers,
      openaiBody(request, config.model),
      signal,
    );
    return posted.kind === "failure" ? failedOutcome(posted) : parseOpenAiReply(posted.text, config.model);
  },
};

export const adaptersByKind = {
  anthropic: anthropicAdapter,
  openai: openaiAdapter,
} satisfies Record<CloudKind, CloudAdapter>;
