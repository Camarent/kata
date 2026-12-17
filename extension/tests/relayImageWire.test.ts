// @ts-nocheck
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { adaptersByKind, type AdapterConfig } from "../src/cloudAdapters";
import type { CloudFetch } from "../src/cloudCall";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import { parseNeutralRequest } from "../src/neutral";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/neutral-request-image.json");
const BASE = "http://127.0.0.1:8080";
const LEASE = "2026-01-01T00:00:00Z";
const IMAGE_BYTES = "a2F0YS1pbWFnZS1ieXRlcw==";
const KEY = "sk-test-SECRETVALUE1234";

const ANTHROPIC_CONFIG: AdapterConfig = { baseUrl: "https://api.anthropic.com", model: "claude-test", key: KEY };
const OPENAI_CONFIG: AdapterConfig = { baseUrl: "https://api.openai.com", model: "gpt-test", key: KEY };

const ANTHROPIC_REPLY = {
  content: [{ type: "text", text: '{"category":"ops"}' }],
  usage: { input_tokens: 1, output_tokens: 1 },
};
const OPENAI_REPLY = {
  choices: [{ message: { role: "assistant", content: '{"category":"ops"}' } }],
  usage: { prompt_tokens: 1, completion_tokens: 1 },
};

/** Fake cloud fetch that answers with one canned JSON body and records the request bodies sent. */
function cloudFetch(reply: unknown): { fetchFn: CloudFetch; bodies: string[] } {
  const bodies: string[] = [];
  const fetchFn: CloudFetch = async (_url, init) => {
    bodies.push(String(init.body));
    return new Response(JSON.stringify(reply), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return { fetchFn, bodies };
}

/** Fake core fetch that answers each call in order with the next canned response and records the calls. */
function scriptedFetch(answers: { status: number; json: unknown }[]) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const answer = answers[sent.length - 1];
    if (answer === undefined) throw new Error("unexpected core call");
    return new Response(JSON.stringify(answer.json), {
      status: answer.status,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, sent };
}

function clientOver(fetchImpl: typeof fetch): CoreClient {
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  return new CoreClient({ baseUrl: BASE, auth, timeoutMs: 1000, fetchImpl });
}

describe("relay image wire", () => {
  it("parses the worker's one-image request fixture and maps data to base64", () => {
    const text = readFileSync(FIXTURE, "utf8");
    const request = parseNeutralRequest(text);
    expect(request).not.toBeNull();
    expect(request?.images).toEqual([{ media_type: "image/png", base64: IMAGE_BYTES }]);
  });

  it("the anthropic adapter body carries the image bytes of the fixture", async () => {
    const request = parseNeutralRequest(readFileSync(FIXTURE, "utf8"));
    if (request === null) throw new Error("fixture did not parse");
    const { fetchFn, bodies } = cloudFetch(ANTHROPIC_REPLY);
    await adaptersByKind.anthropic.call(request, ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(IMAGE_BYTES);
  });

  it("the openai adapter body carries the image bytes of the fixture", async () => {
    const request = parseNeutralRequest(readFileSync(FIXTURE, "utf8"));
    if (request === null) throw new Error("fixture did not parse");
    const { fetchFn, bodies } = cloudFetch(OPENAI_REPLY);
    await adaptersByKind.openai.call(request, OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(`data:image/png;base64,${IMAGE_BYTES}`);
  });

  it("takeNext fails an unparsable leased call back with model_error and returns null", async () => {
    const body = { id: 7, lease_expires_at: LEASE, request: '{"v":1}' };
    const { fetchImpl, sent } = scriptedFetch([
      { status: 200, json: body },
      { status: 200, json: {} },
    ]);
    const relay = relayApi(clientOver(fetchImpl));
    const call = await relay.takeNext(["local"]);
    expect(call).toBeNull();
    expect(sent).toHaveLength(2);
    const fail = sent[1];
    expect(fail?.method).toBe("POST");
    expect(fail?.url).toBe(`${BASE}/relay/7/fail?${new URLSearchParams({ lease_expires_at: LEASE })}`);
    expect(fail?.body).toEqual({ reason: "model_error" });
  });

  it("takeNext still throws when the leased call has no usable id", async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, json: { id: "7", lease_expires_at: LEASE, request: "{}" } }]);
    const relay = relayApi(clientOver(fetchImpl));
    await expect(relay.takeNext(["local"])).rejects.toThrow("relay call id is not an integer");
  });

  it("takeNext still throws when the leased call has no lease", async () => {
    const { fetchImpl } = scriptedFetch([{ status: 200, json: { id: 7, request: "{}" } }]);
    const relay = relayApi(clientOver(fetchImpl));
    await expect(relay.takeNext(["local"])).rejects.toThrow("relay next answer has no call");
  });
});
