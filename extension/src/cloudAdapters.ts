import { ANTHROPIC_API_VERSION, RELAY_MAX_ANSWER_BYTES } from "./config";
import { isRecord, type CloudKind, type NeutralRequest, type NeutralUsage } from "./neutral";

/** The fetch the adapters call: a narrow type so tests pass a typed fake. */
export type CloudFetch = (url: string, init: RequestInit) => Promise<Response>;

export type AdapterFailureReason =
  | "model_error"
  | "timeout"
  | "refused"
  | "auth"
  | "model_rejected"
  | "no_credit"
  | "model_not_found"
  | "too_large";

/**
 * A failure. connectionDropped is set only when the fetch or the body read threw while the signal was
 * not aborted: the server refused or dropped the connection, so the same call may succeed on a retry.
 * status is the HTTP status when the provider sent a reply. limitFieldRejected is set only by the
 * OpenAI-compatible adapter, when its 400 reply names max_completion_tokens as the rejected field.
 */
export type AdapterOutcome =
  | { kind: "ok"; text: string; usage: NeutralUsage | null }
  | { kind: "failure"; reason: AdapterFailureReason; connectionDropped?: true; status?: number; limitFieldRejected?: true };

type FailureOutcome = Extract<AdapterOutcome, { kind: "failure" }>;

/** The OpenAI-compatible key that carries the output token limit. */
export type LimitField = "max_tokens" | "max_completion_tokens";

/** What an adapter needs to reach its provider. The key goes into request headers only. */
export type AdapterConfig = { baseUrl: string; model: string; key: string; limitField?: LimitField };

/** Optional behaviour of one call. A call that passes none behaves as before. */
type AdapterCallOptions = {
  /** One retry after backoffMs when the reply is HTTP 429 or 5xx. Never after an aborted signal. */
  retry?: { backoffMs: number };
  /** Waits the backoff before the retry. Default: a setTimeout promise. */
  sleep?: (ms: number) => Promise<void>;
  /** Leaves the temperature key out of the request body. */
  omitTemperature?: boolean;
};

/** One cloud wire protocol: turns a neutral request into a provider call and back. */
interface CloudAdapter {
  call(
    request: NeutralRequest,
    config: AdapterConfig,
    fetchFn: CloudFetch,
    signal: AbortSignal,
    options?: AdapterCallOptions,
  ): Promise<AdapterOutcome>;
}

type Posted =
  | { kind: "body"; text: string; status: number }
  | {
      kind: "failure";
      reason: AdapterFailureReason;
      status?: number;
      temperatureRejected?: boolean;
      limitFieldRejected?: boolean;
      connectionDropped?: true;
    };

/** A 400 reply whose body contains this text says the model refuses the temperature field. */
const TEMPERATURE_REJECTED_MARKER = "temperature";
/** A 400 reply whose body contains this text says the model refuses max_tokens: use max_completion_tokens. */
const LIMIT_FIELD_REJECTED_MARKER = "max_completion_tokens";
const BAD_REQUEST_STATUS = 400;
const RATE_LIMITED_STATUS = 429;
const SERVER_ERROR_MIN_STATUS = 500;

/** Models that answered 400 about temperature: later calls leave the field out. Lives while the worker lives. */
const modelsRefusingTemperature = new Set<string>();

/** A reply status whose reason needs no body. */
const STATUS_REASONS: ReadonlyMap<number, AdapterFailureReason> = new Map<number, AdapterFailureReason>([
  [401, "auth"],
  [403, "auth"],
  [402, "no_credit"],
  [404, "model_not_found"],
  [413, "too_large"],
]);

/** A reply status whose body names the reason; without a known marker the status gives this default. */
const BODY_STATUS_DEFAULTS: ReadonlyMap<number, AdapterFailureReason> = new Map<number, AdapterFailureReason>([
  [BAD_REQUEST_STATUS, "model_rejected"],
  [RATE_LIMITED_STATUS, "model_error"],
]);

/** Body markers per reason, matched as lowercase substrings of the lowercased body. */
const BODY_MARKER_REASONS: ReadonlyArray<{ reason: AdapterFailureReason; markers: readonly string[] }> = [
  { reason: "no_credit", markers: ["credit balance is too low", "insufficient_quota"] },
  { reason: "model_not_found", markers: ["model_not_found", "not a valid model"] },
  { reason: "too_large", markers: ["prompt is too long", "context_length_exceeded"] },
];

/** The reason a body names through a marker, or null when no marker is in the body. */
function reasonFromBody(text: string): AdapterFailureReason | null {
  const lower = text.toLowerCase();
  for (const { reason, markers } of BODY_MARKER_REASONS) {
    if (markers.some((marker) => lower.includes(marker))) return reason;
  }
  return null;
}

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
 * signal aborted, else model_error with connectionDropped set. A status in STATUS_REASONS gives its
 * reason; a 400 or 429 reads the body for a marker, else its BODY_STATUS_DEFAULTS reason; other
 * non-ok model_error, and a body over the cap refused. Every failure after a reply carries that
 * reply's status. No outcome carries the body text.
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
    const status = response.status;
    const statusReason = STATUS_REASONS.get(status);
    if (statusReason !== undefined) return { kind: "failure", reason: statusReason, status };
    const bodyDefault = BODY_STATUS_DEFAULTS.get(status);
    if (bodyDefault !== undefined) {
      const errorText = await readCapped(response).catch(() => null);
      const reason = (errorText === null ? null : reasonFromBody(errorText)) ?? bodyDefault;
      const badRequest = status === BAD_REQUEST_STATUS && errorText !== null;
      const rejected = badRequest && errorText.includes(TEMPERATURE_REJECTED_MARKER);
      const limitRejected = badRequest && errorText.includes(LIMIT_FIELD_REJECTED_MARKER);
      return { kind: "failure", reason, status, temperatureRejected: rejected, limitFieldRejected: limitRejected };
    }
    if (!response.ok) return { kind: "failure", reason: "model_error", status };
    const text = await readCapped(response);
    if (text === null) return { kind: "failure", reason: "refused", status };
    return { kind: "body", text, status };
  } catch {
    if (signal.aborted) return { kind: "failure", reason: "timeout" };
    return { kind: "failure", reason: "model_error", connectionDropped: true };
  }
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** One post, plus the single retry the options ask for: only on HTTP 429 or 5xx, never after an abort. */
async function postWithRetry(
  fetchFn: CloudFetch,
  url: string,
  headers: Record<string, string>,
  payload: Record<string, unknown>,
  signal: AbortSignal,
  options: AdapterCallOptions,
): Promise<Posted> {
  const posted = await post(fetchFn, url, headers, payload, signal);
  if (options.retry === undefined || posted.kind !== "failure" || signal.aborted) return posted;
  const status = posted.status;
  // A 429 that names a credit or quota marker is not transient: only a plain 429 or 5xx retries.
  if (posted.reason !== "model_error") return posted;
  if (status !== RATE_LIMITED_STATUS && (status === undefined || status < SERVER_ERROR_MIN_STATUS)) return posted;
  await (options.sleep ?? defaultSleep)(options.retry.backoffMs);
  // The signal may have aborted during the backoff: then the retry is not sent.
  if (signal.aborted) return posted;
  return post(fetchFn, url, headers, payload, signal);
}

/** The adapter outcome of a failed post; the connection-level flag and the HTTP status are kept only when set. */
function failedOutcome(posted: Extract<Posted, { kind: "failure" }>): FailureOutcome {
  const status = posted.status === undefined ? {} : { status: posted.status };
  if (posted.connectionDropped === true) {
    return { kind: "failure", reason: posted.reason, connectionDropped: true, ...status };
  }
  return { kind: "failure", reason: posted.reason, ...status };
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
export const USAGE_MODEL_MAX_CHARS = 100;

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

function parseAnthropicReply(text: string, requestedModel: string, status: number): AdapterOutcome {
  const reply = parseJsonObject(text);
  if (reply === null || !Array.isArray(reply.content)) return { kind: "failure", reason: "model_error", status };
  const replyText = reply.content
    .filter(isTextBlock)
    .map((block) => block.text)
    .join("");
  if (replyText === "") return { kind: "failure", reason: "model_error", status };
  return {
    kind: "ok",
    text: replyText,
    usage: numericUsage(reply, "input_tokens", "output_tokens", requestedModel),
  };
}

const anthropicAdapter: CloudAdapter = {
  async call(request, config, fetchFn, signal, options = {}) {
    const headers: Record<string, string> = {
      "x-api-key": config.key,
      "anthropic-version": ANTHROPIC_API_VERSION,
      "anthropic-dangerous-direct-browser-access": "true",
      "Content-Type": "application/json",
    };
    const url = `${config.baseUrl}/v1/messages`;
    const omit = options.omitTemperature === true || modelsRefusingTemperature.has(config.model);
    const first = omit ? { ...request, temperature: null } : request;
    let posted = await postWithRetry(
      fetchFn,
      url,
      headers,
      anthropicBody(first, config.model),
      signal,
      options,
    );
    if (posted.kind === "failure" && posted.temperatureRejected === true && first.temperature !== null) {
      // Newer models refuse the temperature field: remember that, and ask once more without it.
      modelsRefusingTemperature.add(config.model);
      posted = await postWithRetry(
        fetchFn,
        url,
        headers,
        anthropicBody({ ...request, temperature: null }, config.model),
        signal,
        options,
      );
    }
    if (posted.kind === "failure") return failedOutcome(posted);
    return parseAnthropicReply(posted.text, config.model, posted.status);
  },
};

/** The limit field when the config names none: the classic max_tokens key. */
const DEFAULT_LIMIT_FIELD: LimitField = "max_tokens";

/** OpenAI Chat Completions body: an image is an image_url data: URL, placed before the text. The limit key is limitField. */
function openaiBody(request: NeutralRequest, model: string, limitField: LimitField): Record<string, unknown> {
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
    [limitField]: request.max_tokens,
    ...temperatureField(request),
  };
}

function parseOpenAiReply(text: string, requestedModel: string, status: number): AdapterOutcome {
  const reply = parseJsonObject(text);
  if (reply === null || !Array.isArray(reply.choices)) return { kind: "failure", reason: "model_error", status };
  const first: unknown = reply.choices[0];
  const message = isRecord(first) ? first.message : undefined;
  if (!isRecord(message) || typeof message.content !== "string" || message.content === "") {
    return { kind: "failure", reason: "model_error", status };
  }
  return {
    kind: "ok",
    text: message.content,
    usage: numericUsage(reply, "prompt_tokens", "completion_tokens", requestedModel),
  };
}

const openaiAdapter: CloudAdapter = {
  async call(request, config, fetchFn, signal, options = {}) {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(config.key === "" ? {} : { Authorization: `Bearer ${config.key}` }),
    };
    const body = options.omitTemperature === true ? { ...request, temperature: null } : request;
    const posted = await postWithRetry(
      fetchFn,
      `${config.baseUrl}/chat/completions`,
      headers,
      openaiBody(body, config.model, config.limitField ?? DEFAULT_LIMIT_FIELD),
      signal,
      options,
    );
    if (posted.kind === "failure") {
      const outcome = failedOutcome(posted);
      return posted.limitFieldRejected === true ? { ...outcome, limitFieldRejected: true } : outcome;
    }
    return parseOpenAiReply(posted.text, config.model, posted.status);
  },
};

export const adaptersByKind = {
  anthropic: anthropicAdapter,
  openai: openaiAdapter,
} satisfies Record<CloudKind, CloudAdapter>;
