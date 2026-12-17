import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import type { RelayCall } from "../src/coreClientRelay";
import type { NeutralRequest, NeutralResult } from "../src/neutral";
import { fakeCoreFetch } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

/** A 204 answer: no call waits, or a post was accepted. */
const NO_CONTENT = () => new Response(null, { status: 204 });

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
    const fake = fakeCoreFetch({ "GET /relay/next": NO_CONTENT });
    const relay = relayApi(clientOver(fake));
    // Act
    await relay.takeNext(["local", "cloud"]);
    // Assert
    expect(fake.calls[0]?.url.href).toBe(`${BASE}/relay/next?target=local&target=cloud&format=2`);
  });

  it("takeNext resolves null on a 204 answer", async () => {
    const fake = fakeCoreFetch({ "GET /relay/next": NO_CONTENT });
    const relay = relayApi(clientOver(fake));
    await expect(relay.takeNext(["cloud"])).resolves.toBeNull();
  });

  it("takeNext returns the parsed neutral request with its target", async () => {
    // Arrange
    const fake = fakeCoreFetch({
      "GET /relay/next": () => ({
        id: 7,
        kind: "relay.cloud",
        lease_expires_at: CALL.leaseExpiresAt,
        request: JSON.stringify(NEUTRAL),
        target: "cloud",
      }),
    });
    const relay = relayApi(clientOver(fake));
    // Act
    const call = await relay.takeNext(["cloud"]);
    // Assert
    expect(call).toEqual(CALL);
  });

  it("takeNext fails back a leased call whose request is not a neutral request and returns null", async () => {
    const fake = fakeCoreFetch({
      "GET /relay/next": () => ({
        id: 7,
        kind: "relay.cloud",
        lease_expires_at: CALL.leaseExpiresAt,
        request: '{"v":1}',
      }),
      "POST /relay/{job_id}/fail": NO_CONTENT,
    });
    const relay = relayApi(clientOver(fake));
    expect(await relay.takeNext(["cloud"])).toBeNull();
    expect(fake.calls[1]?.url.href).toContain("/relay/7/fail?");
    expect(fake.calls[1]?.body).toEqual({ reason: "model_error" });
  });

  it("postResult posts the neutral result to the result path with the lease query", async () => {
    // Arrange
    const fake = fakeCoreFetch({ "POST /relay/{job_id}/result": NO_CONTENT });
    const relay = relayApi(clientOver(fake));
    const result: NeutralResult = { v: 2, engine: "cloud", text: "answer", usage: null };
    // Act
    await relay.postResult(CALL, result);
    // Assert
    expect(fake.calls[0]?.url.href).toBe(`${BASE}/relay/7/result?lease_expires_at=2026-12-09T10%3A00%3A00Z`);
    expect(fake.calls[0]?.method).toBe("POST");
    expect(fake.calls[0]?.body).toEqual({ result });
  });

  it("postFailure with a guard sends its rule and found_in beside the reason", async () => {
    // Arrange
    const fake = fakeCoreFetch({ "POST /relay/{job_id}/fail": NO_CONTENT });
    const relay = relayApi(clientOver(fake));
    // Act
    await relay.postFailure(CALL, "secret_blocked", { rule: "aws_access_key", foundIn: "system" });
    // Assert
    expect(fake.calls[0]?.body).toEqual({ reason: "secret_blocked", rule: "aws_access_key", found_in: "system" });
  });

  it("postFailure without a guard sends only the reason", async () => {
    // Arrange
    const fake = fakeCoreFetch({ "POST /relay/{job_id}/fail": NO_CONTENT });
    const relay = relayApi(clientOver(fake));
    // Act
    await relay.postFailure(CALL, "model_error");
    // Assert
    expect(fake.calls[0]?.body).toEqual({ reason: "model_error" });
  });
});
