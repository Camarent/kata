import { ANTHROPIC_API_VERSION, CLOUD_CALL_TIMEOUT_MS, RELAY_MAX_ANSWER_BYTES } from "./config";
import type { StoredCloudKey } from "./cloudKey";

/** The fetch the module calls: a narrow type so tests pass a typed fake. */
export type CloudFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Why a cloud call produced no answer. Never carries the key or the provider's error text. */
export type CloudFailure = "no_key" | "auth" | "timeout" | "model_error" | "refused";

/** Result of one cloud call: the raw answer body, or the failure reason. */
export type CloudCallOutcome = { kind: "answer"; body: string } | { kind: "failure"; reason: CloudFailure };

/** Result of a key test against the API: ok, a rejected key, or no answer from the origin. */
export type CloudKeyTest = "ok" | "auth" | "unreachable";

const MESSAGES_PATH = "/v1/messages";
const MODELS_PATH = "/v1/models";
const AUTH_STATUSES: readonly number[] = [401, 403];

/** Headers every Anthropic call sends; the key appears only here. */
function anthropicHeaders(apiKey: string): Record<string, string> {
  return {
    "x-api-key": apiKey,
    "anthropic-version": ANTHROPIC_API_VERSION,
    "anthropic-dangerous-direct-browser-access": "true",
    "Content-Type": "application/json",
  };
}

/**
 * Reads the body as text, stopping at RELAY_MAX_ANSWER_BYTES. Returns null when the body is over
 * the cap; the reader is cancelled then, so an endless origin stream is not read further.
 */
async function readCapped(response: Response): Promise<string | null> {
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

/** Largest max_tokens a relayed request may ask for: twice the shipped provider max_tokens (4096). */
export const CLOUD_MAX_TOKENS_CAP = 8192;

/** The only top-level keys a relayed request may carry: the keys the worker's messages_payload sends. */
const ALLOWED_REQUEST_KEYS: ReadonlySet<string> = new Set(["model", "max_tokens", "system", "messages", "temperature"]);

/**
 * True when request is a plain JSON object whose only keys are ALLOWED_REQUEST_KEYS, with a
 * non-empty string model, an integer max_tokens from 1 to CLOUD_MAX_TOKENS_CAP, and a messages array.
 * Any other key (tools, stream, tool_choice, metadata) makes the request refused.
 */
function isMessagesRequest(request: unknown): boolean {
  if (typeof request !== "object" || request === null || Array.isArray(request)) return false;
  const body = request as Record<string, unknown>;
  if (!Object.keys(body).every((key) => ALLOWED_REQUEST_KEYS.has(key))) return false;
  const { model, max_tokens: maxTokens, messages } = body;
  return (
    typeof model === "string" &&
    model !== "" &&
    typeof maxTokens === "number" &&
    Number.isInteger(maxTokens) &&
    maxTokens >= 1 &&
    maxTokens <= CLOUD_MAX_TOKENS_CAP &&
    Array.isArray(messages)
  );
}

/**
 * Sends the request to the stored origin's messages endpoint and returns the raw body text.
 * Failures map to a reason: auth for 401/403, timeout past CLOUD_CALL_TIMEOUT_MS, model_error
 * for other non-ok or network errors, refused for a body over RELAY_MAX_ANSWER_BYTES or a
 * request that isMessagesRequest rejects (the origin is not called), no_key when no key is stored.
 */
export async function askAnthropic(
  fetchFn: CloudFetch,
  stored: StoredCloudKey | null,
  request: unknown,
): Promise<CloudCallOutcome> {
  if (stored === null || stored.apiKey === "") return failure("no_key");
  if (!isMessagesRequest(request)) return failure("refused");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOUD_CALL_TIMEOUT_MS);
  try {
    const response = await fetchFn(`${stored.baseUrl}${MESSAGES_PATH}`, {
      method: "POST",
      headers: anthropicHeaders(stored.apiKey),
      body: JSON.stringify(request),
      redirect: "error",
      signal: controller.signal,
    });
    if (AUTH_STATUSES.includes(response.status)) return failure("auth");
    if (!response.ok) return failure("model_error");
    const text = await readCapped(response);
    if (text === null) return failure("refused");
    return { kind: "answer", body: text };
  } catch {
    return failure(controller.signal.aborted ? "timeout" : "model_error");
  } finally {
    clearTimeout(timer);
  }
}

/** Checks the stored key with a GET of the models endpoint. ok, auth for a rejected key, unreachable for anything else. */
export async function testCloudKey(fetchFn: CloudFetch, stored: StoredCloudKey): Promise<CloudKeyTest> {
  if (stored.apiKey === "") return "auth";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLOUD_CALL_TIMEOUT_MS);
  try {
    const response = await fetchFn(`${stored.baseUrl}${MODELS_PATH}`, {
      method: "GET",
      headers: anthropicHeaders(stored.apiKey),
      redirect: "error",
      signal: controller.signal,
    });
    if (response.ok) return "ok";
    if (AUTH_STATUSES.includes(response.status)) return "auth";
    return "unreachable";
  } catch {
    return "unreachable";
  } finally {
    clearTimeout(timer);
  }
}

/** Builds a failure outcome; the only way this module reports one. */
function failure(reason: CloudFailure): CloudCallOutcome {
  return { kind: "failure", reason };
}
