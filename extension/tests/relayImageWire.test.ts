import { describe, expect, it } from "vitest";
import { adaptersByKind, type AdapterConfig } from "../src/cloudAdapters";
import type { CloudFetch } from "../src/cloudCall";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import { parseNeutralRequest } from "../src/neutral";
import { fakeCoreFetch } from "./helpers/coreMocks";
import { readText } from "./helpers/nodeFs";

/** Relative to the add-on folder, the folder readText starts from. */
const FIXTURE = "../tests/fixtures/neutral-request-image.json";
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

/** A 204 answer: no call waits, or a post was accepted. */
const NO_CONTENT = () => new Response(null, { status: 204 });

function clientOver(fetchImpl: typeof fetch): CoreClient {
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  return new CoreClient({ baseUrl: BASE, auth, timeoutMs: 1000, fetchImpl });
}

describe("relay image wire", () => {
  it("parses the worker's one-image request fixture and maps data to base64", () => {
    const text = readText(FIXTURE);
    const request = parseNeutralRequest(text);
    expect(request).not.toBeNull();
    expect(request?.images).toEqual([{ media_type: "image/png", base64: IMAGE_BYTES }]);
  });

  it("the anthropic adapter body carries the image bytes of the fixture", async () => {
    const request = parseNeutralRequest(readText(FIXTURE));
    if (request === null) throw new Error("fixture did not parse");
    const { fetchFn, bodies } = cloudFetch(ANTHROPIC_REPLY);
    await adaptersByKind.anthropic.call(request, ANTHROPIC_CONFIG, fetchFn, new AbortController().signal);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(IMAGE_BYTES);
  });

  it("the openai adapter body carries the image bytes of the fixture", async () => {
    const request = parseNeutralRequest(readText(FIXTURE));
    if (request === null) throw new Error("fixture did not parse");
    const { fetchFn, bodies } = cloudFetch(OPENAI_REPLY);
    await adaptersByKind.openai.call(request, OPENAI_CONFIG, fetchFn, new AbortController().signal);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(`data:image/png;base64,${IMAGE_BYTES}`);
  });

  it("takeNext fails an unparsable leased call back with model_error and returns null", async () => {
    const fake = fakeCoreFetch({
      "GET /relay/next": () => ({ id: 7, kind: "relay.chat", lease_expires_at: LEASE, request: '{"v":1}' }),
      "POST /relay/{job_id}/fail": NO_CONTENT,
    });
    const relay = relayApi(clientOver(fake));
    const call = await relay.takeNext(["local"]);
    expect(call).toBeNull();
    expect(fake.calls).toHaveLength(2);
    const fail = fake.calls[1];
    expect(fail?.method).toBe("POST");
    expect(fail?.url.href).toBe(`${BASE}/relay/7/fail?${new URLSearchParams({ lease_expires_at: LEASE })}`);
    expect(fail?.body).toEqual({ reason: "model_error" });
  });

  // The malformed replies below break the typed NextResponse on purpose, so they are plain Responses.
  it("takeNext still throws when the leased call has no usable id", async () => {
    const fake = fakeCoreFetch({
      "GET /relay/next": () => Response.json({ id: "7", lease_expires_at: LEASE, request: "{}" }),
    });
    const relay = relayApi(clientOver(fake));
    await expect(relay.takeNext(["local"])).rejects.toThrow("relay call id is not an integer");
  });

  it("takeNext still throws when the leased call has no lease", async () => {
    const fake = fakeCoreFetch({
      "GET /relay/next": () => Response.json({ id: 7, request: "{}" }),
    });
    const relay = relayApi(clientOver(fake));
    await expect(relay.takeNext(["local"])).rejects.toThrow("relay next answer has no call");
  });
});
