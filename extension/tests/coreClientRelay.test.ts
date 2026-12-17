import { describe, expect, it, vi } from "vitest";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import type { RelayCall } from "../src/coreClientRelay";
import type { NeutralRequest, NeutralResult } from "../src/neutral";

const BASE = "http://127.0.0.1:8080";

interface Sent {
  url: string;
  method: string;
  body: unknown;
}

/** Fake fetch that records each call and answers with `status` and `json` (no body on 204). */
function fakeFetch(status: number, json: unknown = {}) {
  const sent: Sent[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    return new Response(status === 204 ? null : JSON.stringify(json), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
  return { fetchImpl: fn as unknown as typeof fetch, sent };
}

function clientOver(fetchImpl: typeof fetch): CoreClient {
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  return new CoreClient({ baseUrl: BASE, auth, timeoutMs: 1000, fetchImpl });
}

const NEUTRAL: NeutralRequest = {
  v: 2,
  target: "cloud",
  task_class: "scan_classify",
  system: "sys",
  user: "hello",
  images: [],
  temperature: null,
  max_tokens: 64,
};

const CALL: RelayCall = {
  id: 7,
  leaseExpiresAt: "2026-12-09T10:00:00Z",
  request: NEUTRAL,
  target: "cloud",
};

describe("relayApi contract v2", () => {
  it("takeNext asks for format 2 and one target query value per target", async () => {
    // Arrange
    const { fetchImpl, sent } = fakeFetch(204);
    const relay = relayApi(clientOver(fetchImpl));
    // Act
    await relay.takeNext(["local", "cloud"]);
    // Assert
    expect(sent[0]?.url).toBe(`${BASE}/relay/next?target=local&target=cloud&format=2`);
  });

  it("takeNext resolves null on a 204 answer", async () => {
    const { fetchImpl } = fakeFetch(204);
    const relay = relayApi(clientOver(fetchImpl));
    await expect(relay.takeNext(["cloud"])).resolves.toBeNull();
  });

  it("takeNext returns the parsed neutral request with its target", async () => {
    // Arrange
    const body = {
      id: 7,
      lease_expires_at: CALL.leaseExpiresAt,
      request: JSON.stringify(NEUTRAL),
    };
    const { fetchImpl } = fakeFetch(200, body);
    const relay = relayApi(clientOver(fetchImpl));
    // Act
    const call = await relay.takeNext(["cloud"]);
    // Assert
    expect(call).toEqual(CALL);
  });

  it("takeNext fails back a leased call whose request is not a neutral request and returns null", async () => {
    const body = { id: 7, lease_expires_at: CALL.leaseExpiresAt, request: "{\"v\":1}" };
    const { fetchImpl, sent } = fakeFetch(200, body);
    const relay = relayApi(clientOver(fetchImpl));
    expect(await relay.takeNext(["cloud"])).toBeNull();
    expect(sent[1]?.url).toContain("/relay/7/fail?");
    expect(sent[1]?.body).toEqual({ reason: "model_error" });
  });

  it("postResult posts the neutral result to the result path with the lease query", async () => {
    // Arrange
    const { fetchImpl, sent } = fakeFetch(204);
    const relay = relayApi(clientOver(fetchImpl));
    const result: NeutralResult = { v: 2, engine: "cloud", text: "answer", usage: null };
    // Act
    await relay.postResult(CALL, result);
    // Assert
    expect(sent[0]).toEqual({
      url: `${BASE}/relay/7/result?lease_expires_at=2026-12-09T10%3A00%3A00Z`,
      method: "POST",
      body: { result },
    });
  });

  it("postFailure with a guard sends its rule and found_in beside the reason", async () => {
    // Arrange
    const { fetchImpl, sent } = fakeFetch(204);
    const relay = relayApi(clientOver(fetchImpl));
    // Act
    await relay.postFailure(CALL, "secret_blocked", { rule: "aws_access_key", foundIn: "system" });
    // Assert
    expect(sent[0]?.body).toEqual({ reason: "secret_blocked", rule: "aws_access_key", found_in: "system" });
  });

  it("postFailure without a guard sends only the reason", async () => {
    // Arrange
    const { fetchImpl, sent } = fakeFetch(204);
    const relay = relayApi(clientOver(fetchImpl));
    // Act
    await relay.postFailure(CALL, "model_error");
    // Assert
    expect(sent[0]?.body).toEqual({ reason: "model_error" });
  });
});
