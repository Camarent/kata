import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCAL_MODEL_TIMEOUT_MS, REQUEST_TIMEOUT_MS, RELAY_MAX_ANSWER_BYTES } from "../src/config";
import { createCoreAuth } from "../src/backgroundBackend";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import { type RelayDeps, relayPass, startRelayLoop } from "../src/relayLoop";
import type { StoredCloudKey } from "../src/cloudKey";
import type { LocalModelSettings } from "../src/localModel";
import type { ChromeLike } from "../src/messages";
import type { Session } from "../src/types";

const CORE = "http://core.test";
const MODEL = "http://127.0.0.1:11434";
const SETTINGS: LocalModelSettings = { scheme: "http", host: "127.0.0.1", port: 11434, modelName: "m", useLocalModel: true };
const REMOTE: LocalModelSettings = { scheme: "https", host: "models.example.test", port: 443, modelName: "m", useLocalModel: true };
const SESSION: Session = { baseUrl: CORE };
const CORE_ORIGIN = new URL(CORE).origin;
const MODEL_ORIGIN = new URL(MODEL).origin;

/** Origin (scheme, host, port) of a URL, or null when it does not parse. Tests compare origins, never prefixes. */
function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Host name of a URL, or null when it does not parse. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/** One request the fake network received. */
interface Sent {
  url: string;
  method: string;
  auth: string | null;
  body: string | undefined;
  redirect: RequestRedirect | undefined;
}

/**
 * Fake network for the core and the local model, routed by URL: the core origin is the core, any other
 * origin is the local model. `next` is the queue of GET /relay/next answers (a body, or null for 204).
 * `model` is the model's reply, "down" for a refused connection, or "hang" for an answer that never
 * arrives before the request signal aborts.
 */
function fakeNetwork(script: { next?: unknown[]; model?: Response | "down" | "hang"; resultStatus?: number }) {
  const sent: Sent[] = [];
  const queue = [...(script.next ?? [])];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = init?.method ?? "GET";
    sent.push({
      url,
      method,
      auth: new Headers(init?.headers).get("Authorization"),
      body: typeof init?.body === "string" ? init.body : undefined,
      redirect: init?.redirect,
    });
    if (originOf(url) !== CORE_ORIGIN) {
      if (script.model === undefined || script.model === "down") throw new TypeError("fetch failed");
      if (script.model === "hang") {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal?.aborted) reject(signal.reason);
          else signal?.addEventListener("abort", () => reject(signal.reason));
        });
      }
      return script.model;
    }
    if (new URL(url).pathname === "/relay/next") {
      const body = queue.shift() ?? null;
      return body === null ? new Response(null, { status: 204 }) : Response.json(body);
    }
    const isResult = url.includes("/relay/") && url.includes("/result");
    return new Response(null, { status: isResult ? (script.resultStatus ?? 204) : 204 });
  });
  return { fn, sent };
}

/** Relay deps over the fake network: the session, the settings and the fetch are the given ones. */
function depsOver(
  net: ReturnType<typeof fakeNetwork>,
  options: { session?: Session | null; settings?: LocalModelSettings; hostGranted?: boolean; cloudKey?: StoredCloudKey | null } = {},
): RelayDeps {
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  return {
    signedInSession: async () => (options.session === undefined ? SESSION : options.session),
    relayFor: (baseUrl) => relayApi(new CoreClient({ baseUrl, auth, timeoutMs: 1000, fetchImpl: net.fn })),
    localModel: async () => options.settings ?? SETTINGS,
    cloudKey: async () => options.cloudKey ?? null,
    fetchFn: net.fn,
    permissions: { request: async () => false, contains: async () => options.hostGranted ?? false },
    localModelTimeoutMs: LOCAL_MODEL_TIMEOUT_MS,
    modelCache: {},
  };
}

/** Relay deps whose local server lists `models` on GET /api/tags; every other request goes to the fake network. */
function depsWithTags(net: ReturnType<typeof fakeNetwork>, settings: LocalModelSettings, models: unknown): RelayDeps {
  return {
    ...depsOver(net, { settings }),
    fetchFn: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (new URL(String(input)).pathname === "/api/tags") return Response.json(models);
      return net.fn(input, init);
    },
  };
}

/**
 * Relay deps where the core goes to the fake network and the model answers `reply` after `answerAfterMs`.
 * The model request still aborts on its signal, as a real fetch does.
 */
function slowModelDeps(net: ReturnType<typeof fakeNetwork>, answerAfterMs: number, reply: Response): RelayDeps {
  const deps = depsOver(net);
  return {
    ...deps,
    fetchFn: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (originOf(String(input)) === CORE_ORIGIN) return net.fn(input, init);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, answerAfterMs);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(init.signal?.reason);
        });
      });
      return reply;
    },
  };
}

/** A leased call as the core sends it on GET /relay/next. */
function leased(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 7, lease_expires_at: "2026-12-02T10:00:00+00:00", request: '{"prompt":"hi"}', ...extra };
}

/** The core result or failure posts the network saw, by path suffix. */
function postsTo(sent: Sent[], suffix: string): Sent[] {
  return sent.filter((s) => s.method === "POST" && s.url.includes(suffix));
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("relayPass answers a leased call", () => {
  it("posts the model's raw answer for the lease", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("raw answer", { status: 200 }) });
    const outcome = await relayPass(depsOver(net));
    expect(outcome).toBe("served");
    const [result] = postsTo(net.sent, "/relay/7/result");
    expect(result?.url).toBe(`${CORE}/relay/7/result?lease_expires_at=2026-12-02T10%3A00%3A00%2B00%3A00`);
    expect(JSON.parse(result?.body ?? "null")).toEqual({ answer: "raw answer" });
  });

  it("sends the call body to the local chat endpoint with the saved model name", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
    await relayPass(depsOver(net));
    const [model] = net.sent.filter((s) => originOf(s.url) === MODEL_ORIGIN);
    expect(model?.url).toBe(`${MODEL}/v1/chat/completions`);
    expect(model?.body).toBe('{"prompt":"hi","model":"m"}');
  });

  it("fills the model from the server list when the saved name is empty", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
    const deps = depsWithTags(net, { ...SETTINGS, modelName: "" }, { models: [{ name: "llama3" }] });
    await relayPass(deps);
    const [model] = net.sent.filter((s) => originOf(s.url) === MODEL_ORIGIN);
    expect(JSON.parse(model?.body ?? "null")).toEqual({ prompt: "hi", model: "llama3" });
  });

  it("fills the model with the saved name over the server list", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
    await relayPass(depsWithTags(net, SETTINGS, { models: [{ name: "llama3" }] }));
    const [model] = net.sent.filter((s) => originOf(s.url) === MODEL_ORIGIN);
    expect(JSON.parse(model?.body ?? "null")).toEqual({ prompt: "hi", model: "m" });
  });

  it("sends a body that names its model untouched", async () => {
    const request = '{"model":"x","prompt":"hi"}';
    const net = fakeNetwork({ next: [leased({ request })], model: new Response("ok", { status: 200 }) });
    await relayPass(depsWithTags(net, { ...SETTINGS, modelName: "" }, { models: [{ name: "llama3" }] }));
    const [model] = net.sent.filter((s) => originOf(s.url) === MODEL_ORIGIN);
    expect(model?.body).toBe(request);
  });

  it("sends the user token on core calls and no credential to the model", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
    await relayPass(depsOver(net));
    const core = net.sent.filter((s) => originOf(s.url) === CORE_ORIGIN);
    expect(core.length).toBeGreaterThan(0);
    for (const call of core) expect(call.auth).toBe("Bearer tok-user");
    const [model] = net.sent.filter((s) => originOf(s.url) === MODEL_ORIGIN);
    expect(model?.auth).toBeNull();
  });

  it("never sends to a URL the core answer carries", async () => {
    const evil = "http://203.0.113.9:9/v1/chat/completions";
    const net = fakeNetwork({ next: [leased({ url: evil, host: "203.0.113.9" })], model: new Response("ok", { status: 200 }) });
    await relayPass(depsOver(net));
    const sentToEvil = net.sent.filter((s) => hostOf(s.url) === "203.0.113.9");
    expect(sentToEvil).toEqual([]);
    expect(net.sent.some((s) => s.url === `${MODEL}/v1/chat/completions`)).toBe(true);
  });

  it("sends the model request with redirect error", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
    await relayPass(depsOver(net));
    const [model] = net.sent.filter((s) => originOf(s.url) === MODEL_ORIGIN);
    expect(model?.redirect).toBe("error");
  });

  it("answers a remote https host when the host permission is granted", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("remote answer", { status: 200 }) });
    const outcome = await relayPass(depsOver(net, { settings: REMOTE, hostGranted: true }));
    expect(outcome).toBe("served");
    expect(net.sent.some((s) => hostOf(s.url) === "models.example.test")).toBe(true);
    const [result] = postsTo(net.sent, "/relay/7/result");
    expect(JSON.parse(result?.body ?? "null")).toEqual({ answer: "remote answer" });
  });

  it("refuses a remote host without the host permission: no model request, refused posted", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
    await relayPass(depsOver(net, { settings: REMOTE, hostGranted: false }));
    expect(net.sent.some((s) => hostOf(s.url) === "models.example.test")).toBe(false);
    const [failure] = postsTo(net.sent, "/relay/7/fail");
    expect(JSON.parse(failure?.body ?? "null")).toEqual({ reason: "refused" });
  });
});

describe("relayPass with the local model off", () => {
  it("returns off with no core call and no model request", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
    const outcome = await relayPass(depsOver(net, { settings: { ...SETTINGS, useLocalModel: false } }));
    expect(outcome).toBe("off");
    expect(net.fn).not.toHaveBeenCalled();
  });
});

describe("startRelayLoop follows the local model flag", () => {
  it("starts polling once the local model is turned on, without a restart", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
    let on = false;
    const base = depsOver(net);
    const deps = { ...base, localModel: async () => ({ ...SETTINGS, useLocalModel: on }) };
    const loop = startRelayLoop(deps, 1, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(net.fn).not.toHaveBeenCalled();
    on = true;
    await vi.waitFor(() => expect(postsTo(net.sent, "/relay/7/result")).toHaveLength(1));
    loop.stop();
  });
});

describe("relayPass posts a failure reason", () => {
  it("model_error when the model server is down", async () => {
    const net = fakeNetwork({ next: [leased()], model: "down" });
    await relayPass(depsOver(net));
    const [failure] = postsTo(net.sent, "/relay/7/fail");
    expect(JSON.parse(failure?.body ?? "null")).toEqual({ reason: "model_error" });
    expect(postsTo(net.sent, "/relay/7/result")).toEqual([]);
  });

  it("timeout when the model does not answer in time", async () => {
    vi.useFakeTimers();
    // AbortSignal.timeout runs on a native timer fake timers do not move, so the timeout is built on setTimeout.
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
      return controller.signal;
    });
    try {
      const net = fakeNetwork({ next: [leased()], model: "hang" });
      const pass = relayPass(depsOver(net));
      await vi.advanceTimersByTimeAsync(LOCAL_MODEL_TIMEOUT_MS + 1);
      expect(await pass).toBe("served");
      const [failure] = postsTo(net.sent, "/relay/7/fail");
      expect(JSON.parse(failure?.body ?? "null")).toEqual({ reason: "timeout" });
      expect(postsTo(net.sent, "/relay/7/result")).toEqual([]);
    } finally {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("a model that answers after the core request timeout still succeeds", async () => {
    vi.useFakeTimers();
    // The signal must fire on fake time too, so a model request timed out at REQUEST_TIMEOUT_MS would abort here.
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
      return controller.signal;
    });
    try {
      const net = fakeNetwork({ next: [leased()] });
      const pass = relayPass(slowModelDeps(net, REQUEST_TIMEOUT_MS + 1, new Response("slow answer", { status: 200 })));
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 1);
      expect(await pass).toBe("served");
      expect(postsTo(net.sent, "/relay/7/fail")).toEqual([]);
      expect(postsTo(net.sent, "/relay/7/result")).toHaveLength(1);
    } finally {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("the model request aborts after LOCAL_MODEL_TIMEOUT_MS", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    try {
      const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
      await relayPass(depsOver(net));
      expect(timeoutSpy).toHaveBeenCalledWith(LOCAL_MODEL_TIMEOUT_MS);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("model_rejected when the model answers 400", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("bad body", { status: 400 }) });
    await relayPass(depsOver(net));
    const [failure] = postsTo(net.sent, "/relay/7/fail");
    expect(JSON.parse(failure?.body ?? "null")).toEqual({ reason: "model_rejected" });
  });

  it("model_rejected when the model answers 404", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("no such model", { status: 404 }) });
    await relayPass(depsOver(net));
    const [failure] = postsTo(net.sent, "/relay/7/fail");
    expect(JSON.parse(failure?.body ?? "null")).toEqual({ reason: "model_rejected" });
  });

  it("timeout at the injected local model timeout, not before", async () => {
    vi.useFakeTimers();
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
      return controller.signal;
    });
    try {
      const net = fakeNetwork({ next: [leased()], model: "hang" });
      const pass = relayPass({ ...depsOver(net), localModelTimeoutMs: 500 });
      await vi.advanceTimersByTimeAsync(499);
      expect(postsTo(net.sent, "/relay/7/fail")).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pass).toBe("served");
      const [failure] = postsTo(net.sent, "/relay/7/fail");
      expect(JSON.parse(failure?.body ?? "null")).toEqual({ reason: "timeout" });
    } finally {
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("model_error when the model answers a non-2xx status", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("boom", { status: 500 }) });
    await relayPass(depsOver(net));
    const [failure] = postsTo(net.sent, "/relay/7/fail");
    expect(JSON.parse(failure?.body ?? "null")).toEqual({ reason: "model_error" });
  });

  it("refused when the core refuses the answer as over its cap", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("long", { status: 200 }), resultStatus: 413 });
    await relayPass(depsOver(net));
    const [failure] = postsTo(net.sent, "/relay/7/fail");
    expect(JSON.parse(failure?.body ?? "null")).toEqual({ reason: "refused" });
  });

  it("refused when the model answer is over the cap, and the body stops being read at the cap", async () => {
    // 1000 chunks of 1 KiB: far past the cap. The reader must stop near the cap, not drain the body.
    const chunk = new Uint8Array(1024);
    let pulls = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 1000) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const net = fakeNetwork({ next: [leased()], model: new Response(endless, { status: 200 }) });
    await relayPass(depsOver(net));
    const [failure] = postsTo(net.sent, "/relay/7/fail");
    expect(JSON.parse(failure?.body ?? "null")).toEqual({ reason: "refused" });
    expect(postsTo(net.sent, "/relay/7/result")).toEqual([]);
    expect(pulls).toBeLessThan(RELAY_MAX_ANSWER_BYTES / chunk.byteLength + 4);
  });

  it("posts an answer of exactly the cap as the answer", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("a".repeat(RELAY_MAX_ANSWER_BYTES), { status: 200 }) });
    await relayPass(depsOver(net));
    const [result] = postsTo(net.sent, "/relay/7/result");
    expect(JSON.parse(result?.body ?? "null")).toEqual({ answer: "a".repeat(RELAY_MAX_ANSWER_BYTES) });
  });

  it("rejects a core call with a non-integer id: no model request", async () => {
    const net = fakeNetwork({ next: [leased({ id: "7" })], model: new Response("ok", { status: 200 }) });
    await expect(relayPass(depsOver(net))).rejects.toThrow("relay call id is not an integer");
    expect(net.sent.some((s) => originOf(s.url) === MODEL_ORIGIN)).toBe(false);
  });
});

describe("relayPass sign-out and idle", () => {
  it("makes no core call and reports signed-out when signed out", async () => {
    const net = fakeNetwork({ next: [leased()], model: new Response("ok", { status: 200 }) });
    const outcome = await relayPass(depsOver(net, { session: null }));
    expect(outcome).toBe("signed-out");
    expect(net.sent).toEqual([]);
  });

  it("reports idle and posts nothing when no call waits", async () => {
    const net = fakeNetwork({ next: [] });
    const outcome = await relayPass(depsOver(net));
    expect(outcome).toBe("idle");
    expect(net.sent.map((s) => s.url)).toEqual([`${CORE}/relay/next?kind=relay.chat`]);
  });
});

const CLOUD_ORIGIN = "https://api.anthropic.com";
const CLOUD_KEY: StoredCloudKey = { apiKey: "sk-ant-SENTINEL-do-not-post", baseUrl: CLOUD_ORIGIN };
const CLOUD_REQUEST = JSON.stringify({ model: "m", max_tokens: 16, messages: [{ role: "user", content: "hi" }] });
const LOCAL_OFF: LocalModelSettings = { ...SETTINGS, useLocalModel: false };

/** The kind query values of each core lease poll, in the order the network saw them. */
function kindsAsked(sent: Sent[]): string[][] {
  return sent
    .filter((s) => s.url.startsWith(`${CORE}/relay/next`))
    .map((s) => new URL(s.url).searchParams.getAll("kind"));
}

describe("relayPass asks the core for each kind that applies", () => {
  it("local model off with a granted key polls relay.cloud only", async () => {
    const net = fakeNetwork({ next: [] });
    await relayPass(depsOver(net, { settings: LOCAL_OFF, cloudKey: CLOUD_KEY, hostGranted: true }));
    expect(kindsAsked(net.sent)).toEqual([["relay.cloud"]]);
  });

  it("local model on without a key polls relay.chat only, even when the host is granted", async () => {
    const net = fakeNetwork({ next: [] });
    await relayPass(depsOver(net, { hostGranted: true }));
    expect(kindsAsked(net.sent)).toEqual([["relay.chat"]]);
  });

  it("local model on with a granted key polls both kinds", async () => {
    const net = fakeNetwork({ next: [] });
    await relayPass(depsOver(net, { cloudKey: CLOUD_KEY, hostGranted: true }));
    expect(kindsAsked(net.sent)).toEqual([["relay.chat", "relay.cloud"]]);
  });

  it("a stored key without the host permission is not polled: off with no core call", async () => {
    const net = fakeNetwork({ next: [leased({ kind: "relay.cloud", request: CLOUD_REQUEST })] });
    const outcome = await relayPass(depsOver(net, { settings: LOCAL_OFF, cloudKey: CLOUD_KEY, hostGranted: false }));
    expect(outcome).toBe("off");
    expect(net.fn).not.toHaveBeenCalled();
  });
});

describe("relayPass answers a relay.cloud call through Anthropic", () => {
  it("posts the raw body of the answer for the lease", async () => {
    const net = fakeNetwork({
      next: [leased({ kind: "relay.cloud", request: CLOUD_REQUEST })],
      model: new Response('{"content":[]}', { status: 200 }),
    });
    const outcome = await relayPass(depsOver(net, { settings: LOCAL_OFF, cloudKey: CLOUD_KEY, hostGranted: true }));
    expect(outcome).toBe("served");
    expect(net.sent.find((s) => originOf(s.url) === CLOUD_ORIGIN)?.url).toBe(`${CLOUD_ORIGIN}/v1/messages`);
    const posts = postsTo(net.sent, "/relay/7/result");
    expect(posts).toHaveLength(1);
    const posted: unknown = JSON.parse(posts[0]?.body ?? "null");
    expect(posted).toEqual({ answer: '{"content":[]}' });
  });

  it("posts auth when Anthropic rejects the key", async () => {
    const net = fakeNetwork({
      next: [leased({ kind: "relay.cloud", request: CLOUD_REQUEST })],
      model: new Response("denied", { status: 401 }),
    });
    await relayPass(depsOver(net, { settings: LOCAL_OFF, cloudKey: CLOUD_KEY, hostGranted: true }));
    const posts = postsTo(net.sent, "/relay/7/fail");
    expect(posts).toHaveLength(1);
    const posted: unknown = JSON.parse(posts[0]?.body ?? "null");
    expect(posted).toEqual({ reason: "auth" });
  });

  it("refused when the core refuses the answer as over its cap, as for a local call", async () => {
    const net = fakeNetwork({
      next: [leased({ kind: "relay.cloud", request: CLOUD_REQUEST })],
      model: new Response('{"content":[]}', { status: 200 }),
      resultStatus: 413,
    });
    await relayPass(depsOver(net, { settings: LOCAL_OFF, cloudKey: CLOUD_KEY, hostGranted: true }));
    const posts = postsTo(net.sent, "/relay/7/fail");
    expect(posts).toHaveLength(1);
    const posted: unknown = JSON.parse(posts[0]?.body ?? "null");
    expect(posted).toEqual({ reason: "refused" });
  });

  it("never puts the key in a core call body or URL", async () => {
    const net = fakeNetwork({
      next: [leased({ kind: "relay.cloud", request: CLOUD_REQUEST })],
      model: new Response('{"content":[]}', { status: 200 }),
    });
    await relayPass(depsOver(net, { settings: LOCAL_OFF, cloudKey: CLOUD_KEY, hostGranted: true }));
    const coreCalls = net.sent.filter((s) => originOf(s.url) === CORE_ORIGIN);
    expect(coreCalls.length).toBeGreaterThan(0);
    for (const call of coreCalls) expect(`${call.url}${call.body ?? ""}`).not.toContain(CLOUD_KEY.apiKey);
  });
});

describe("startRelayLoop", () => {
  it("reports the failure of a pass to onError, then ends at sign-out", async () => {
    const net = fakeNetwork({ next: [] });
    const failure = new Error("storage read failed");
    let passes = 0;
    const base = depsOver(net);
    const signedInSession = async (): Promise<Session | null> => {
      passes += 1;
      if (passes === 1) throw failure;
      return null;
    };
    const errors: unknown[] = [];
    const loop = startRelayLoop({ ...base, signedInSession }, 1, (err) => errors.push(err));
    await vi.waitFor(() => expect(loop.isRunning()).toBe(false));
    expect(errors).toEqual([failure]);
    expect(net.sent).toEqual([]);
  });

  it("ends at sign-out without an error", async () => {
    const net = fakeNetwork({ next: [] });
    let signedIn = true;
    const base = depsOver(net);
    const errors: unknown[] = [];
    const loop = startRelayLoop({ ...base, signedInSession: async () => (signedIn ? SESSION : null) }, 1, (err) => errors.push(err));
    signedIn = false;
    await vi.waitFor(() => expect(loop.isRunning()).toBe(false));
    expect(errors).toEqual([]);
  });
});

describe("the backend's OIDC session serves the relay", () => {
  it("two concurrent refreshes make one refresh request", async () => {
    const store: Record<string, unknown> = {
      "kata.oidc": { accessToken: "old", refreshToken: "r1", expiresAt: 0, issuer: "https://pocket-id.test", clientId: "kata-ext" },
    };
    const area = {
      get: async (key: string) => (key in store ? { [key]: store[key] } : {}),
      set: async (items: Record<string, unknown>) => {
        Object.assign(store, items);
      },
      remove: async (key: string) => {
        delete store[key];
      },
    };
    const refreshFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
      return Response.json({ access_token: "new", expires_in: 3600, refresh_token: "r2" });
    });
    // The refresh path never reads chrome.identity, so the api needs no identity area here.
    const api = {} as unknown as ChromeLike;
    const core = createCoreAuth(api, area, refreshFetch as unknown as typeof fetch);
    const [first, second] = await Promise.all([core.auth.refresh(), core.auth.refresh()]);
    expect(refreshFetch).toHaveBeenCalledTimes(1);
    expect(first).toBe("new");
    expect(second).toBe("new");
  });
});

describe("startLocalRelay on the background entry", () => {
  it("the background entry starts a relay loop that takes calls with the user token", async () => {
    const store: Record<string, unknown> = {
      "kata.session": { baseUrl: CORE },
      "kata.localModel": { scheme: "http", host: "127.0.0.1", port: 11434, modelName: "m", useLocalModel: true },
      "kata.oidc": { accessToken: "tok-user", refreshToken: "r", expiresAt: Date.now() + 3_600_000 },
    };
    const local = {
      get: async (key: string) => (key in store ? { [key]: store[key] } : {}),
      set: async (items: Record<string, unknown>) => {
        Object.assign(store, items);
      },
      remove: async (key: string) => {
        delete store[key];
      },
    };
    const listener = () => undefined;
    vi.stubGlobal("chrome", {
      action: { onClicked: { addListener: listener } },
      tabs: { onUpdated: { addListener: listener } },
      runtime: { onMessage: { addListener: listener }, onInstalled: { addListener: listener }, onStartup: { addListener: listener } },
      scripting: {},
      storage: { local, onChanged: { addListener: listener } },
    });
    const net = fakeNetwork({ next: [] });
    vi.stubGlobal("fetch", net.fn);

    // The entry runs at import time, so the import comes after the chrome stub.
    const entry = await import("../src/background");
    await vi.waitFor(() => expect(net.sent.some((s) => s.url.startsWith(`${CORE}/relay/next`))).toBe(true));
    const next = net.sent.find((s) => s.url.startsWith(`${CORE}/relay/next`));
    expect(next?.auth).toBe("Bearer tok-user");
    const started = entry.backgroundRelay();
    started?.stop();
    expect(started?.isRunning()).toBe(false);
  });

  it("the popup backend and the relay share one OIDC refresh", async () => {
    const store: Record<string, unknown> = {
      "kata.session": { baseUrl: CORE },
      "kata.localModel": { scheme: "http", host: "127.0.0.1", port: 11434, modelName: "m", useLocalModel: true },
      "kata.oidc": { accessToken: "old", refreshToken: "r1", expiresAt: 0, issuer: "https://pocket-id.test", clientId: "kata-ext" },
    };
    const local = {
      get: async (key: string) => (key in store ? { [key]: store[key] } : {}),
      set: async (items: Record<string, unknown>) => {
        Object.assign(store, items);
      },
      remove: async (key: string) => {
        delete store[key];
      },
    };
    const listener = () => undefined;
    vi.stubGlobal("chrome", {
      action: { onClicked: { addListener: listener } },
      tabs: { onUpdated: { addListener: listener } },
      runtime: { onMessage: { addListener: listener }, onInstalled: { addListener: listener }, onStartup: { addListener: listener } },
      scripting: {},
      storage: { local, onChanged: { addListener: listener } },
    });
    // The token endpoint holds its answer until released, so the two refreshes overlap.
    let tokenCalls = 0;
    let release = (): void => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const net = fakeNetwork({ next: [] });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (String(input).includes("/api/oidc/token")) {
          tokenCalls += 1;
          await released;
          return Response.json({ access_token: "new", expires_in: 3600, refresh_token: "r2" });
        }
        return net.fn(input, init);
      }),
    );

    // The entry runs at import time: the relay's first pass refreshes the expired token and holds the refresh.
    // resetModules: the earlier test already loaded the entry, and a cached module would not run it again.
    vi.resetModules();
    const entry = await import("../src/background");
    await vi.waitFor(() => expect(tokenCalls).toBe(1));
    // The popup backend's call joins that same refresh: it must not start a second one.
    const popup = entry.backgroundBackend()?.progress.load(1).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await popup;
    expect(tokenCalls).toBe(1);
    entry.backgroundRelay()?.stop();
  });
});
