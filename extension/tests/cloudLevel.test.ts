import { afterEach, describe, expect, it, vi } from "vitest";
import { RELAY_ANSWER_BUDGET_MS } from "../src/config";
import { runCloudLevel, type CloudLevelDeps, type CloudLevelTier } from "../src/cloudLevel";
import type { CloudLevel, CloudSetup, CloudSetups, LevelEntry } from "../src/cloudSetups";
import type { NeutralRequest } from "../src/neutral";

const FIRST = "https://first.test/v1";
const SECOND = "https://second.test/v1";
const AWS_KEY = "AKIA" + "ABCDEFGH" + "IJKLMNOP";
const TIER: CloudLevelTier = { deadlineMs: 90000, backoffMs: 0 };
const FIRST_SETUP: CloudSetup = { id: "s1", name: "First", kind: "openai", baseUrl: FIRST, apiKey: "sk-first-key" };
const SECOND_SETUP: CloudSetup = { id: "s2", name: "Second", kind: "openai", baseUrl: SECOND, apiKey: "sk-second-key" };
const OK: Reply = { status: 200 };

/** A provider answer: an HTTP status, a dropped connection, or a request that times out. */
type Reply = { status: number } | "drop" | "timeout";

interface Sent {
  url: string;
  auth: string;
  body: string;
}

interface Fake {
  fetch: typeof fetch;
  sent: Sent[];
}

afterEach(() => {
  vi.restoreAllMocks();
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function chatOk(): Response {
  return json({ choices: [{ message: { content: "answer" } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
}

function answer(reply: Reply): Promise<Response> {
  if (reply === "drop") return Promise.reject(new TypeError("fetch failed"));
  if (reply === "timeout") return Promise.reject(new DOMException("aborted", "AbortError"));
  return Promise.resolve(reply.status === 200 ? chatOk() : json({ error: "no" }, reply.status));
}

/** A fake of the two providers: each address answers with its own reply and records what it was sent. */
function fakeCloud(first: Reply, second: Reply = OK): Fake {
  const sent: Sent[] = [];
  const fetchFn = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    sent.push({ url, auth: new Headers(init?.headers).get("Authorization") ?? "", body: String(init?.body) });
    return answer(url.startsWith(SECOND) ? second : first);
  };
  return { fetch: fetchFn, sent };
}

/** Makes the next AbortSignal.timeout already aborted, so the adapter reads the request as timed out. */
function abortNextTimeout(): void {
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(AbortSignal.abort());
}

function request(user = "hello", images: NeutralRequest["images"] = []): NeutralRequest {
  return { v: 2, target: "cloud", task_class: "test", system: "system", user, images, temperature: null, max_tokens: 10 };
}

function entry(setupId: string, model: string, readsImages: boolean | null = null): LevelEntry {
  return { setupId, model, limitField: "max_tokens", readsImages };
}

function setupsWith(quick: LevelEntry[]): CloudSetups {
  return { setups: [FIRST_SETUP, SECOND_SETUP], levels: { quick, strong: [] } };
}

interface DepsOptions {
  /** Origins the fake permission grants. Default: all. */
  grants?: (origin: string) => boolean;
  /** Clock reading. Default: 0. */
  now?: number;
  cloudGate?: <T>(run: () => Promise<T>) => Promise<T>;
}

function makeDeps(fake: Fake, options: DepsOptions = {}): CloudLevelDeps {
  const grants = options.grants ?? (() => true);
  const now = options.now ?? 0;
  return {
    fetch: fake.fetch,
    permissions: { contains: ({ origins }) => Promise.resolve(origins.every(grants)) },
    clock: { now: () => now },
    startedAt: 0,
    ...(options.cloudGate === undefined ? {} : { cloudGate: options.cloudGate }),
  };
}

function run(level: CloudLevel, req: NeutralRequest, setups: CloudSetups, deps: CloudLevelDeps) {
  return runCloudLevel(level, req, setups, TIER, deps);
}

describe("runCloudLevel: the first entry answers", () => {
  it("sends one request to the first setup's address with its key and model, and records no passed-over try", async () => {
    const fake = fakeCloud(OK);
    const result = await run("quick", request(), setupsWith([entry("s1", "model-a"), entry("s2", "model-b")]), makeDeps(fake));
    expect(result).toMatchObject({ kind: "ok", attempts: [], answeredBy: { setupName: "First", model: "model-a", because: null } });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({ url: `${FIRST}/chat/completions`, auth: "Bearer sk-first-key" });
    expect(fake.sent[0]?.body).toContain('"model":"model-a"');
  });
});

describe("runCloudLevel: the second entry is tried after a passing reason", () => {
  it.each([
    ["no_credit (HTTP 402)", { status: 402 }, "no_credit"],
    ["key_rejected (HTTP 401)", { status: 401 }, "key_rejected"],
    ["offline (connection dropped)", "drop", "offline"],
    ["cloud_error (timeout)", "timeout", "cloud_error"],
    ["cloud_error (HTTP 500)", { status: 500 }, "cloud_error"],
  ] as const)("tries the second setup after %s and names the first", async (_label, first, reason) => {
    if (first === "timeout") abortNextTimeout();
    const fake = fakeCloud(first, OK);
    const result = await run("quick", request(), setupsWith([entry("s1", "model-a"), entry("s2", "model-b")]), makeDeps(fake));
    expect(result).toMatchObject({
      kind: "ok",
      answeredBy: { setupName: "Second", model: "model-b", because: { setupName: "First", reason } },
    });
    const toSecond = fake.sent.filter((sent) => sent.url.startsWith(SECOND));
    expect(toSecond).toHaveLength(1);
    expect(toSecond[0]).toMatchObject({ auth: "Bearer sk-second-key" });
    expect(toSecond.every((sent) => !sent.auth.includes("sk-first-key"))).toBe(true);
  });
});

describe("runCloudLevel: the list stops at a reason that is not passed on", () => {
  it.each([
    ["model_not_found (HTTP 404)", { status: 404 }, "model_not_found"],
    ["model_rejected (HTTP 400)", { status: 400 }, "model_rejected"],
    ["too_large (HTTP 413)", { status: 413 }, "too_large"],
  ] as const)("does not try the second setup after %s", async (_label, first, reason) => {
    const fake = fakeCloud(first, OK);
    const result = await run("quick", request(), setupsWith([entry("s1", "model-a"), entry("s2", "model-b")]), makeDeps(fake));
    expect(result).toMatchObject({ kind: "failure", reason, attempts: [{ setupName: "First", model: "model-a", reason }] });
    expect(fake.sent.filter((sent) => sent.url.startsWith(SECOND))).toHaveLength(0);
  });

  it("does not try the second setup when the first setup's permission is missing", async () => {
    const fake = fakeCloud(OK, OK);
    const grants = (origin: string): boolean => !origin.includes("first.test");
    const result = await run("quick", request(), setupsWith([entry("s1", "model-a"), entry("s2", "model-b")]), makeDeps(fake, { grants }));
    expect(result).toMatchObject({ kind: "failure", reason: "permission_missing" });
    expect(fake.sent).toHaveLength(0);
  });
});

describe("runCloudLevel: the secret scan", () => {
  it("blocks the list before any entry with zero requests to either provider", async () => {
    const fake = fakeCloud(OK, OK);
    const result = await run("quick", request(`my key ${AWS_KEY}`), setupsWith([entry("s1", "model-a"), entry("s2", "model-b")]), makeDeps(fake));
    expect(result).toMatchObject({ kind: "secret_blocked", guard: { foundIn: "user" } });
    expect(fake.sent).toHaveLength(0);
  });
});

describe("runCloudLevel: images and vision", () => {
  const image = { media_type: "image/png", base64: "AAAA" };

  it("skips an entry that does not read images and tries the next one", async () => {
    const fake = fakeCloud(OK, OK);
    const result = await run("quick", request("look", [image]), setupsWith([entry("s1", "model-a", false), entry("s2", "model-b")]), makeDeps(fake));
    expect(result).toMatchObject({ kind: "ok", attempts: [{ setupName: "First", reason: "no_vision" }], answeredBy: { setupName: "Second" } });
    expect(fake.sent.filter((sent) => sent.url.startsWith(FIRST))).toHaveLength(0);
  });

  it("tries an entry whose readsImages is unknown", async () => {
    const fake = fakeCloud(OK, OK);
    const result = await run("quick", request("look", [image]), setupsWith([entry("s1", "model-a", null)]), makeDeps(fake));
    expect(result).toMatchObject({ kind: "ok", answeredBy: { setupName: "First" } });
    expect(fake.sent).toHaveLength(1);
  });

  it("says no entry reads images when every entry is skipped, with zero requests", async () => {
    const fake = fakeCloud(OK, OK);
    const result = await run("quick", request("look", [image]), setupsWith([entry("s1", "model-a", false), entry("s2", "model-b", false)]), makeDeps(fake));
    expect(result).toMatchObject({ kind: "failure", reason: "no_vision" });
    expect(fake.sent).toHaveLength(0);
  });
});

describe("runCloudLevel: an empty list", () => {
  it("gives no_key with zero requests", async () => {
    const fake = fakeCloud(OK, OK);
    const result = await run("quick", request(), setupsWith([]), makeDeps(fake));
    expect(result).toMatchObject({ kind: "failure", reason: "no_key", attempts: [] });
    expect(fake.sent).toHaveLength(0);
  });
});

describe("runCloudLevel: the time budget of each entry", () => {
  it("gives each entry the tier deadline when the budget left is larger", async () => {
    abortNextTimeout();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fake = fakeCloud("timeout", OK);
    await run("quick", request(), setupsWith([entry("s1", "model-a"), entry("s2", "model-b")]), makeDeps(fake));
    expect(timeout.mock.calls).toEqual([[90000], [90000]]);
  });

  it("gives each entry the budget left when it is smaller than the tier deadline", async () => {
    abortNextTimeout();
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const fake = fakeCloud("timeout", OK);
    const now = RELAY_ANSWER_BUDGET_MS - 1000;
    await run("quick", request(), setupsWith([entry("s1", "model-a"), entry("s2", "model-b")]), makeDeps(fake, { now }));
    expect(timeout.mock.calls).toEqual([[1000], [1000]]);
  });

  it("sends nothing when no budget is left", async () => {
    const fake = fakeCloud(OK, OK);
    const result = await run("quick", request(), setupsWith([entry("s1", "model-a")]), makeDeps(fake, { now: RELAY_ANSWER_BUDGET_MS }));
    expect(result).toMatchObject({ kind: "failure", reason: "cloud_error" });
    expect(fake.sent).toHaveLength(0);
  });
});

describe("runCloudLevel: the cloud gate", () => {
  it("is taken once for the whole list", async () => {
    let gates = 0;
    const cloudGate = <T>(runEntries: () => Promise<T>): Promise<T> => {
      gates += 1;
      return runEntries();
    };
    const fake = fakeCloud({ status: 402 }, OK);
    await run("quick", request(), setupsWith([entry("s1", "model-a"), entry("s2", "model-b")]), makeDeps(fake, { cloudGate }));
    expect(gates).toBe(1);
  });
});

describe("runCloudLevel: the adapter config", () => {
  it("passes the entry's limit field to the adapter", async () => {
    const fake = fakeCloud(OK, OK);
    const limited: LevelEntry = { ...entry("s1", "model-a"), limitField: "max_completion_tokens" };
    await run("quick", request(), setupsWith([limited]), makeDeps(fake));
    expect(fake.sent[0]?.body).toContain('"max_completion_tokens"');
  });
});
