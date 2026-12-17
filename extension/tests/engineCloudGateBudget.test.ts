import { describe, expect, it } from "vitest";
import { runEngine, type EngineDeps, type EngineOutcome } from "../src/engine";
import { saveCloudKey } from "../src/cloudKey";
import { LOCAL_MODEL_TIMEOUT_MS, RELAY_ANSWER_BUDGET_MS } from "../src/config";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  saveLocalModelSettings,
} from "../src/localModel";
import type { NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";

const CLOUD_BASE = "https://cloud.test/v1";

function memoryArea(): StorageArea {
  const data = new Map<string, unknown>();
  return {
    async get(key) {
      const value = data.get(key);
      return value === undefined ? {} : { [key]: value };
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) data.set(key, value);
    },
    async remove(key) {
      data.delete(key);
    },
  };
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

interface Fake {
  deps: EngineDeps;
  /** Clock readings at the end of each cloud fetch, in call order. */
  cloudFetchEnds: number[];
  /** Each cloud fetch advances the fake clock by this many milliseconds before answering. */
  cloudCostMs: number;
  /** Each local chat call advances the fake clock by this many milliseconds before answering. */
  localCostMs: number;
}

/** Fake clock and fake host: local server is down, cloud host answers after cloudCostMs on the clock. */
async function fake(options: {
  localUp: boolean;
  cloudCostMs: number;
  localCostMs: number;
}): Promise<Fake> {
  const storage = memoryArea();
  await saveLocalModelSettings(storage, DEFAULT_LOCAL_MODEL_SETTINGS);
  await saveCloudKey(storage, "sk-test-key", CLOUD_BASE, {
    kind: "openai",
    model: "cloud-model",
  });
  let clockMs = 0;
  const cloudFetchEnds: number[] = [];
  const fake: Fake = {
    cloudFetchEnds,
    cloudCostMs: options.cloudCostMs,
    localCostMs: options.localCostMs,
    deps: {
      fetch: async (input: RequestInfo | URL): Promise<Response> => {
        const url = String(input);
        if (url.endsWith("/v1/models")) {
          return options.localUp
            ? json({ data: [{ id: "kata-l" }] })
            : new Response("down", { status: 503 });
        }
        if (url.startsWith(CLOUD_BASE)) {
          clockMs += fake.cloudCostMs;
          cloudFetchEnds.push(clockMs);
          return chatOk();
        }
        // The local model answers only after localCostMs on the clock: a slow answer, not a dropped connection.
        clockMs += fake.localCostMs;
        return new Response("slow", { status: 504 });
      },
      storage,
      permissions: { contains: () => Promise.resolve(true) },
      clock: { now: () => clockMs },
      cache: { model: {} },
    },
  };
  return fake;
}

describe("runEngine cloud gate and relay answer budget", () => {
  it("answers three queued local-target calls from the cloud, each inside the budget", async () => {
    const world = await fake({
      localUp: false,
      cloudCostMs: 35000,
      localCostMs: 0,
    });
    const outcomes = await Promise.all([
      runEngine("local", request(), world.deps),
      runEngine("local", request(), world.deps),
      runEngine("local", request(), world.deps),
    ]);
    expect(outcomes.map((o) => o.kind)).toEqual(["ok", "ok", "ok"]);
    expect(world.cloudFetchEnds).toHaveLength(3);
    for (const end of world.cloudFetchEnds)
      expect(end).toBeLessThanOrEqual(RELAY_ANSWER_BUDGET_MS);
  });

  it("does not start a cloud call whose gate turn comes too late for the answer budget", async () => {
    const world = await fake({
      localUp: false,
      cloudCostMs: 140000,
      localCostMs: 0,
    });
    // First call takes its cloud turn at once and spends 140 s; the second call's turn comes at elapsed 140 s.
    const outcomes: EngineOutcome[] = await Promise.all([
      runEngine("local", request(), world.deps),
      runEngine("local", request(), world.deps),
    ]);
    expect(outcomes[0]?.kind).toBe("ok");
    expect(outcomes[1]).toEqual({ kind: "failure", reason: "timeout" });
    expect(world.cloudFetchEnds).toHaveLength(1);
  });

  it("still runs the cloud call after a local answer that took LOCAL_MODEL_TIMEOUT_MS", async () => {
    const world = await fake({
      localUp: true,
      cloudCostMs: 60000,
      localCostMs: LOCAL_MODEL_TIMEOUT_MS,
    });
    const outcome = await runEngine("local", request(), world.deps);
    expect(outcome.kind).toBe("ok");
    expect(world.cloudFetchEnds).toHaveLength(1);
    expect(world.cloudFetchEnds[0]).toBeLessThanOrEqual(RELAY_ANSWER_BUDGET_MS);
  });
});
