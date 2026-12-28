import { describe, expect, it } from "vitest";
import { CoreClient } from "../src/coreClient";
import type { Schemas } from "../src/generated/coreApi";
import { relayApi } from "../src/coreClientRelay";
import type { NeutralRequest } from "../src/neutral";
import { fakeCoreFetch } from "./helpers/coreMocks";

const BASE = "http://127.0.0.1:8080";

/** A 204 answer: no call waits, or a post was accepted. */
const NO_CONTENT = () => new Response(null, { status: 204 });

function clientOver(fetchImpl: typeof fetch): CoreClient {
  const auth = {
    accessToken: async () => "tok-user",
    refresh: async () => null,
  };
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

const LEASE = "2026-12-09T10:00:00Z";

const GOOD_ROUTE = {
  entries: [
    {
      tier: "local_fast",
      engine: "local",
      model: "llama3.2:3b",
      deadline_ms: 30000,
    },
    {
      tier: "cloud_main",
      engine: "cloud",
      model: "claude-sonnet-4.5",
      deadline_ms: 195000,
    },
  ],
  cloud_retry_backoff_ms: 10000,
  level: "quick",
};

/** A GET /relay/next answer carrying the given route, as the core sends it. */
function leasedWithRoute(route: unknown) {
  // The route is cast: the malformed cases pass shapes the typed core reply would reject.
  return () =>
    ({
      id: 7,
      kind: "relay.cloud",
      lease_expires_at: LEASE,
      request: JSON.stringify(NEUTRAL),
      target: "cloud",
      route,
    }) as Schemas["NextResponse"];
}

describe("relayApi route check", () => {
  it("takeNext passes a good route through with the call", async () => {
    // Arrange
    const fake = fakeCoreFetch({
      "GET /relay/next": leasedWithRoute(GOOD_ROUTE),
    });
    const relay = relayApi(clientOver(fake));
    // Act
    const call = await relay.takeNext(["cloud"]);
    // Assert
    expect(call?.route).toEqual(GOOD_ROUTE);
    expect(call?.request).toEqual(NEUTRAL);
  });

  it.each([
    [
      "a URL as model",
      {
        ...GOOD_ROUTE,
        entries: [
          { ...GOOD_ROUTE.entries[0], model: "https://evil.example/x" },
        ],
      },
    ],
    [
      "an unknown engine",
      {
        ...GOOD_ROUTE,
        entries: [{ ...GOOD_ROUTE.entries[0], engine: "remote" }],
      },
    ],
    [
      "5 entries",
      {
        ...GOOD_ROUTE,
        entries: Array.from({ length: 5 }, () => GOOD_ROUTE.entries[0]),
      },
    ],
    [
      "a deadline of 0",
      {
        ...GOOD_ROUTE,
        entries: [{ ...GOOD_ROUTE.entries[0], deadline_ms: 0 }],
      },
    ],
    [
      "no level",
      {
        entries: GOOD_ROUTE.entries,
        cloud_retry_backoff_ms: GOOD_ROUTE.cloud_retry_backoff_ms,
      },
    ],
    ["an unknown level", { ...GOOD_ROUTE, level: "medium" }],
  ])(
    "takeNext drops a route with %s and keeps the call",
    async (_name, route) => {
      // Arrange
      const fake = fakeCoreFetch({ "GET /relay/next": leasedWithRoute(route) });
      const relay = relayApi(clientOver(fake));
      // Act
      const call = await relay.takeNext(["cloud"]);
      // Assert
      expect(call).not.toBeNull();
      expect(call).not.toHaveProperty("route");
      expect(call?.request).toEqual(NEUTRAL);
    },
  );

  it.each(["quick", "strong"])(
    "takeNext keeps a route of level %s",
    async (level) => {
      // Arrange
      const fake = fakeCoreFetch({
        "GET /relay/next": leasedWithRoute({ ...GOOD_ROUTE, level }),
      });
      const relay = relayApi(clientOver(fake));
      // Act
      const call = await relay.takeNext(["cloud"]);
      // Assert
      expect(call?.route?.level).toBe(level);
    },
  );

  it.each([
    [
      "no model",
      {
        ...GOOD_ROUTE,
        entries: [{ tier: "cloud_main", engine: "cloud", deadline_ms: 195000 }],
      },
    ],
    [
      "an empty model",
      {
        ...GOOD_ROUTE,
        entries: [{ ...GOOD_ROUTE.entries[0], model: "" }],
      },
    ],
  ])("takeNext keeps a route with %s", async (_name, route) => {
    // Arrange
    const fake = fakeCoreFetch({ "GET /relay/next": leasedWithRoute(route) });
    const relay = relayApi(clientOver(fake));
    // Act
    const call = await relay.takeNext(["cloud"]);
    // Assert
    expect(call?.route?.entries).toEqual(route.entries);
  });

  it("postFailure with reason all_failed and attempts sends both fields", async () => {
    // Arrange
    const fake = fakeCoreFetch({ "POST /relay/{job_id}/fail": NO_CONTENT });
    const relay = relayApi(clientOver(fake));
    const call = {
      id: 7,
      leaseExpiresAt: LEASE,
      request: NEUTRAL,
      target: "cloud" as const,
    };
    const attempts = [{ reason: "local_busy" as const, tier: "local_fast" }];
    // Act
    await relay.postFailure(call, "all_failed", undefined, attempts);
    // Assert
    expect(fake.calls[0]?.body).toEqual({ reason: "all_failed", attempts });
  });

  it("postFailure without attempts sends no attempts key", async () => {
    // Arrange
    const fake = fakeCoreFetch({ "POST /relay/{job_id}/fail": NO_CONTENT });
    const relay = relayApi(clientOver(fake));
    const call = {
      id: 7,
      leaseExpiresAt: LEASE,
      request: NEUTRAL,
      target: "cloud" as const,
    };
    // Act
    await relay.postFailure(call, "all_failed");
    // Assert
    expect(fake.calls[0]?.body).toEqual({ reason: "all_failed" });
    expect(fake.calls[0]?.body).not.toHaveProperty("attempts");
  });
});
