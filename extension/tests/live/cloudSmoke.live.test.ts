// @vitest-environment node
// Live smoke test: one real call to the Anthropic entry of adaptersByKind. Run by hand only, never in the default suite.
// The key comes from KATA_LIVE_CLOUD_KEY; without it the case is skipped.
import { describe, expect, it } from "vitest";
import { adaptersByKind } from "../../src/cloudAdapters";
import type { NeutralRequest } from "../../src/neutral";

const LIVE_MODEL = "claude-haiku-5-5";
const LIVE_BASE_URL = "https://api.anthropic.com";
const LIVE_TIMEOUT_MS = 30_000;
const LIVE_MAX_TOKENS = 8;

// The project has no @types/node: declare only the env read this file needs (the runtime global is Node's process).
declare const process: { env: Record<string, string | undefined> };

const liveKey = process.env.KATA_LIVE_CLOUD_KEY ?? "";

describe("cloud smoke (live)", () => {
  it.skipIf(liveKey === "")("anthropic adapter answers one short call", async () => {
    const request: NeutralRequest = {
      v: 2,
      target: "cloud",
      task_class: "smoke",
      system: "Answer with one word.",
      user: "Say hello.",
      images: [],
      temperature: null,
      max_tokens: LIVE_MAX_TOKENS,
    };
    // One call, no retry: the adapter gets no options.
    const outcome = await adaptersByKind.anthropic.call(
      request,
      { baseUrl: LIVE_BASE_URL, model: LIVE_MODEL, key: liveKey },
      globalThis.fetch,
      AbortSignal.timeout(LIVE_TIMEOUT_MS),
    );
    expect(outcome.kind).toBe("ok");
  });
});
