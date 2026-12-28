import { describe, expect, it } from "vitest";
import type { RelayCall, RelayRouteEntry } from "../src/coreClientRelay";
import { DEFAULT_LOCAL_MODEL_SETTINGS } from "../src/localModel";
import type { NeutralRequest } from "../src/neutral";
import { runRoute, type RouteDeps } from "../src/engineRoute";
import { NO_SETUPS } from "./routeSetups";

const LOCAL_ENTRY: RelayRouteEntry = {
  tier: "kata-m",
  engine: "local",
  deadline_ms: 5000,
};

/** One local chat answer: a reply, or a connection thrown away before any answer. */
type ChatAnswer = "ok" | "drop";

interface LocalScript {
  /** Local chat answers in call order; the last one repeats. */
  chats: readonly ChatAnswer[];
  /** Whether the local server still lists its model after a dropped connection. */
  upAfterDrop: boolean;
  /** Whether the local server lists its model before any chat call. Defaults to true. */
  upAtStart?: boolean;
}

interface Harness {
  deps: RouteDeps;
  /** Local chat calls made, in send order. */
  chatCalls: string[];
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function chatOk(): Response {
  return json({
    choices: [{ message: { content: "answer" } }],
    usage: { prompt_tokens: 3, completion_tokens: 4 },
  });
}

function request(): NeutralRequest {
  return {
    v: 2,
    target: "local",
    task_class: "test",
    system: "system",
    user: "hello",
    images: [],
    temperature: null,
    max_tokens: 10,
  };
}

function call(): RelayCall {
  return {
    id: 1,
    leaseExpiresAt: "2030-01-01T00:00:00Z",
    request: request(),
    target: "local",
    route: {
      entries: [LOCAL_ENTRY],
      cloud_retry_backoff_ms: 0,
      level: "quick",
    },
  };
}

/** Fake local server. The probe lists its model until a dropped connection takes it down (per upAfterDrop). */
function harness(script: LocalScript): Harness {
  const chatCalls: string[] = [];
  let up = script.upAtStart ?? true;
  const fetchFn = (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.endsWith("/v1/models"))
      return Promise.resolve(
        up
          ? json({ data: [{ id: "kata-l" }] })
          : new Response("down", { status: 503 }),
      );
    chatCalls.push(url);
    const answer =
      script.chats[Math.min(chatCalls.length - 1, script.chats.length - 1)];
    if (answer === "ok") return Promise.resolve(chatOk());
    up = script.upAfterDrop;
    return Promise.reject(new TypeError("fetch failed"));
  };
  const deps: RouteDeps = {
    fetch: fetchFn,
    permissions: { contains: () => Promise.resolve(true) },
    clock: { now: () => 0 },
    cache: { model: {} },
    settings: DEFAULT_LOCAL_MODEL_SETTINGS,
    setups: NO_SETUPS,
    startedAt: 0,
  };
  return { deps, chatCalls };
}

describe("runRoute: local connection refused or dropped", () => {
  it("refused fetch and failed probe gives local_unreachable", async () => {
    const h = harness({ chats: ["drop"], upAfterDrop: false });
    const run = await runRoute(call(), request(), h.deps);
    expect(run.outcome).toEqual({
      kind: "failure",
      reason: "local_unreachable",
      missing: "local",
    });
    expect(h.chatCalls).toHaveLength(1);
  });

  it("server down before any chat gives local_unreachable with no send", async () => {
    const h = harness({ chats: ["ok"], upAfterDrop: true, upAtStart: false });
    const run = await runRoute(call(), request(), h.deps);
    expect(run.outcome).toEqual({
      kind: "failure",
      reason: "local_unreachable",
      missing: "local",
    });
    expect(h.chatCalls).toHaveLength(0);
  });

  it("one dropped connection then a good reply succeeds on the retry", async () => {
    const h = harness({ chats: ["drop", "ok"], upAfterDrop: true });
    const run = await runRoute(call(), request(), h.deps);
    expect(run.outcome).toMatchObject({
      kind: "ok",
      result: { engine: "local", text: "answer" },
    });
    expect(h.chatCalls).toHaveLength(2);
  });

  it("two dropped connections give local_unreachable with no third send", async () => {
    const h = harness({ chats: ["drop"], upAfterDrop: true });
    const run = await runRoute(call(), request(), h.deps);
    expect(run.outcome).toEqual({
      kind: "failure",
      reason: "local_unreachable",
      missing: "local",
    });
    expect(h.chatCalls).toHaveLength(2);
  });

  it.each([
    ["refused and probe down", { chats: ["drop"], upAfterDrop: false }],
    ["two drops", { chats: ["drop"], upAfterDrop: true }],
  ] as const)("%s never reads as model_error", async (_name, script) => {
    const h = harness({ chats: script.chats, upAfterDrop: script.upAfterDrop });
    const run = await runRoute(call(), request(), h.deps);
    expect(run.outcome).not.toEqual({ kind: "failure", reason: "model_error" });
  });
});
