import { describe, expect, it } from "vitest";
import type { AdapterOutcome } from "../src/cloudAdapters";
import type { RelayCall, RelayRouteEntry } from "../src/coreClientRelay";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  type LocalModelSettings,
} from "../src/localModel";
import type { NeutralRequest } from "../src/neutral";
import { relayReasonOf } from "../src/cloudLevel";
import { runRoute, type RouteDeps } from "../src/engineRoute";
import { NO_SETUPS, storedSetups, twoSetups } from "./routeSetups";

const CLOUD_BASE = "https://cloud.test/v1";
const SECOND_BASE = "https://cloud-second.test/v1";
const LOCAL_ENTRY: RelayRouteEntry = {
  tier: "kata-m",
  engine: "local",
  deadline_ms: 20,
};
const CLOUD_ENTRY: RelayRouteEntry = {
  tier: "kata-c",
  engine: "cloud",
  deadline_ms: 5000,
};
const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";
/** A non-loopback local host: the host permission is checked for it. Fake host, not a real address. */
const REMOTE_LOCAL_SETTINGS: LocalModelSettings = {
  ...DEFAULT_LOCAL_MODEL_SETTINGS,
  scheme: "https",
  host: "llm.test",
};

type Failure = Extract<AdapterOutcome, { kind: "failure" }>;

interface Options {
  /** HTTP status of each cloud answer; 200 answers the chat. */
  cloudStatus?: number;
  /** Local chat: "ok" answers, "refuse" drops the connection every time. */
  local?: "ok" | "refuse";
  /** HTTP status the local chat answers with instead of a reply, e.g. 401 or 404. */
  localStatus?: number;
  /** Which host origins the fake permission grants. Default: all. */
  grants?: (origin: string) => boolean;
  /** Cloud setups stored or not. Default: stored. */
  key?: boolean;
}

interface Harness {
  deps: RouteDeps;
  /** Number of requests that reached the cloud host. */
  cloudRequests: () => number;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function chatOk(): Response {
  return json({
    choices: [{ message: { content: "answer" } }],
    usage: { prompt_tokens: 3, completion_tokens: 4 },
  });
}

function request(user = "hello"): NeutralRequest {
  return {
    v: 2,
    target: "local",
    task_class: "test",
    system: "system",
    user,
    images: [],
    temperature: null,
    max_tokens: 10,
  };
}

function call(
  entries: readonly RelayRouteEntry[],
  target: "local" | "cloud" = "local",
): RelayCall {
  return {
    id: 1,
    leaseExpiresAt: "2030-01-01T00:00:00Z",
    request: request(),
    target,
    route: { entries: [...entries], cloud_retry_backoff_ms: 0, level: "quick" },
  };
}

/** A fake fetch: the local model list, the local chat and the cloud chat. Counts the cloud requests. */
function harness(options: Options = {}): Harness {
  let cloudCount = 0;
  const fetchFn = (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.endsWith("/v1/models"))
      return Promise.resolve(json({ data: [{ id: "kata-l" }] }));
    if (url.startsWith(CLOUD_BASE)) {
      cloudCount += 1;
      const status = options.cloudStatus ?? 200;
      return Promise.resolve(
        status === 200 ? chatOk() : json({ error: "no" }, status),
      );
    }
    if (options.local === "refuse")
      return Promise.reject(new TypeError("fetch failed"));
    if (options.localStatus !== undefined)
      return Promise.resolve(json({ error: "no" }, options.localStatus));
    return Promise.resolve(chatOk());
  };
  const grants = options.grants ?? (() => true);
  const deps: RouteDeps = {
    fetch: fetchFn,
    permissions: {
      contains: ({ origins }) => Promise.resolve(origins.every(grants)),
    },
    clock: { now: () => 0 },
    cache: { model: {} },
    settings: DEFAULT_LOCAL_MODEL_SETTINGS,
    setups:
      options.key === false ? NO_SETUPS : storedSetups("stored-model", CLOUD_BASE),
    startedAt: 0,
  };
  return { deps, cloudRequests: () => cloudCount };
}

const onlyCloud = (origin: string): boolean => origin.includes("cloud.test");
const notCloud = (origin: string): boolean => !origin.includes("cloud.test");

describe("relayReasonOf: a cloud failure's posted reason", () => {
  it.each([
    ["auth", "key_rejected"],
    ["no_credit", "no_credit"],
    ["model_not_found", "model_not_found"],
    ["too_large", "too_large"],
    ["model_rejected", "model_rejected"],
    ["timeout", "cloud_error"],
    ["refused", "cloud_error"],
    ["model_error", "cloud_error"],
  ] as const)("maps adapter reason %s to %s", (reason, posted) => {
    const failure: Failure = { kind: "failure", reason };
    expect(relayReasonOf(failure)).toBe(posted);
  });

  it("maps a dropped connection to offline", () => {
    const failure: Failure = {
      kind: "failure",
      reason: "refused",
      connectionDropped: true,
    };
    expect(relayReasonOf(failure)).toBe("offline");
  });
});

describe("runRoute: a failed local call posts no cloud reason", () => {
  it.each([
    [401, "model_error"],
    [404, "model_error"],
  ])("a local %i posts %s and no cloud key reason", async (status, posted) => {
    const h = harness({ localStatus: status });
    const run = await runRoute(call([LOCAL_ENTRY]), request(), h.deps);
    expect(run.outcome).toEqual({ kind: "failure", reason: posted });
    expect(run.attempts.map((a) => a.reason)).toEqual([posted]);
  });
});

describe("runRoute: a cloud entry with no host permission", () => {
  it("posts permission_missing and sends no request to the provider", async () => {
    const h = harness({ grants: notCloud });
    const run = await runRoute(call([CLOUD_ENTRY], "cloud"), request(), h.deps);
    expect(run.outcome).toEqual({
      kind: "failure",
      reason: "permission_missing",
      missing: "permission",
    });
    expect(h.cloudRequests()).toBe(0);
  });

  it("adds no attempt for a non-loopback local entry without permission, and the cloud entry answers", async () => {
    const h = harness({ grants: onlyCloud });
    h.deps.settings = REMOTE_LOCAL_SETTINGS;
    const run = await runRoute(
      call([LOCAL_ENTRY, CLOUD_ENTRY]),
      request(),
      h.deps,
    );
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { engine: "cloud" },
    });
    expect(run.attempts).toEqual([]);
  });
});

describe("runRoute: the posted reason of several failed entries", () => {
  it("posts permission_missing over local_unreachable when both failed", async () => {
    const h = harness({ local: "refuse", grants: notCloud });
    const run = await runRoute(
      call([LOCAL_ENTRY, CLOUD_ENTRY]),
      request(),
      h.deps,
    );
    expect(run.attempts.map((a) => a.reason)).toEqual([
      "local_unreachable",
      "permission_missing",
    ]);
    expect(run.outcome).toEqual({
      kind: "failure",
      reason: "permission_missing",
      missing: "permission",
    });
  });

  it("posts all_failed when the failures have no priority reason", async () => {
    const h = harness({ local: "refuse", cloudStatus: 500 });
    const run = await runRoute(
      call([LOCAL_ENTRY, CLOUD_ENTRY]),
      request(),
      h.deps,
    );
    expect(run.attempts.map((a) => a.reason)).toEqual([
      "local_unreachable",
      "cloud_error",
    ]);
    expect(run.outcome).toEqual({ kind: "failure", reason: "all_failed" });
  });

  it("keeps the own reason of one failed entry", async () => {
    const h = harness({ cloudStatus: 500 });
    const run = await runRoute(call([CLOUD_ENTRY], "cloud"), request(), h.deps);
    expect(run.outcome).toEqual({ kind: "failure", reason: "cloud_error" });
  });
});

describe("runRoute: a stopped cloud chain", () => {
  it("after key_rejected the later cloud entry is not called and the later local entry is", async () => {
    const h = harness({ cloudStatus: 401 });
    const run = await runRoute(
      call([CLOUD_ENTRY, CLOUD_ENTRY, LOCAL_ENTRY], "cloud"),
      request(),
      h.deps,
    );
    expect(h.cloudRequests()).toBe(1);
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { engine: "local" },
    });
  });

  it("after no_key the later cloud entry is not called and the later local entry is", async () => {
    const h = harness({ key: false });
    const run = await runRoute(
      call([CLOUD_ENTRY, CLOUD_ENTRY, LOCAL_ENTRY], "cloud"),
      request(),
      h.deps,
    );
    expect(h.cloudRequests()).toBe(0);
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { engine: "local" },
    });
  });

  it("after no_credit the later cloud entry is not called and the later local entry is", async () => {
    const h = harness({ cloudStatus: 402 });
    const run = await runRoute(
      call([CLOUD_ENTRY, CLOUD_ENTRY, LOCAL_ENTRY], "cloud"),
      request(),
      h.deps,
    );
    expect(h.cloudRequests()).toBe(1);
    expect(run.attempts.map((a) => a.reason)).toEqual(["no_credit"]);
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { engine: "local" },
    });
  });

  it("after permission_missing the later cloud entry is not called and the later local entry is", async () => {
    const h = harness({ grants: notCloud });
    const run = await runRoute(
      call([CLOUD_ENTRY, CLOUD_ENTRY, LOCAL_ENTRY], "cloud"),
      request(),
      h.deps,
    );
    expect(h.cloudRequests()).toBe(0);
    expect(run.attempts.map((a) => a.reason)).toEqual(["permission_missing"]);
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { engine: "local" },
    });
  });
});

describe("runRoute: two setups in the level list", () => {
  /** A harness whose first and second setup answer with their own HTTP status. */
  function twoSetupHarness(firstStatus: number, secondStatus: number): Harness {
    const h = harness();
    h.deps.setups = twoSetups("stored-model", CLOUD_BASE, SECOND_BASE);
    h.deps.fetch = (input: RequestInfo | URL): Promise<Response> =>
      Promise.resolve(
        json({ error: "no" }, String(input).startsWith(SECOND_BASE) ? secondStatus : firstStatus),
      );
    return h;
  }

  it.each([
    [500, "cloud_error", 402, "no_credit", "no_credit"],
    [401, "key_rejected", 402, "no_credit", "no_credit"],
    [500, "cloud_error", 401, "key_rejected", "key_rejected"],
    [500, "cloud_error", 500, "cloud_error", "all_failed"],
  ] as const)(
    "posts one attempt per setup: %i %s then %i %s gives %s",
    async (firstStatus, first, secondStatus, second, posted) => {
      const h = twoSetupHarness(firstStatus, secondStatus);
      const run = await runRoute(call([CLOUD_ENTRY], "cloud"), request(), h.deps);
      expect(run.attempts).toEqual([
        { tier: "kata-c", reason: first },
        { tier: "kata-c", reason: second },
      ]);
      expect(run.outcome).toEqual({ kind: "failure", reason: posted });
    },
  );
});

describe("runRoute: the model named in the posted result", () => {
  it.each([
    ["stored-model", "stored-model"],
    ["m".repeat(101), "m".repeat(100)],
  ])("names the model %s with zero counts when the reply has no usage", async (stored, named) => {
    const h = harness();
    h.deps.setups = storedSetups(stored, CLOUD_BASE);
    h.deps.fetch = () => Promise.resolve(json({ choices: [{ message: { content: "answer" } }] }));
    const run = await runRoute(call([CLOUD_ENTRY], "cloud"), request(), h.deps);
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { usage: { input_tokens: 0, output_tokens: 0, model: named } },
    });
  });
});

describe("runRoute: secret scan", () => {
  it("posts secret_blocked and sends no cloud request for a request holding a secret", async () => {
    const h = harness();
    const run = await runRoute(
      call([CLOUD_ENTRY], "cloud"),
      request(AWS_KEY),
      h.deps,
    );
    expect(run.outcome).toMatchObject({
      kind: "failure",
      reason: "secret_blocked",
    });
    expect(h.cloudRequests()).toBe(0);
  });
});
