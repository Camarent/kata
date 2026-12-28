import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RELAY_ALARM_NAME } from "../src/config";
import { CoreClient } from "../src/coreClient";
import { relayApi } from "../src/coreClientRelay";
import { loadEngineMissing } from "../src/engineStatus";
import { DEFAULT_LOCAL_MODEL_SETTINGS, saveLocalModelSettings } from "../src/localModel";
import { type RelayDeps, type RelayLoop, RELAY_POLL_MS, relayPass, startRelayLoop } from "../src/relayLoop";
import { type RelayAlarmsApi, wireRelayAlarm } from "../src/relayKeepalive";
import type { EngineName, NeutralRequest } from "../src/neutral";
import type { StorageArea } from "../src/tokenStore";
import type { Session } from "../src/types";
import { LEVEL_ROUTE } from "./routeSetups";

const CORE = "http://core.test";
const SESSION: Session = { baseUrl: CORE };
const LEASE = "2026-12-09T10:00:00+00:00";
const LOCAL_ANSWER = "fake local answer";
/** A documentation-range address: never reached, the engine fetch is faked. */
const UNGRANTED_HOST = "192.0.2.10";

/** In-memory storage for the engine settings and the missing note. */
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

/** One request the fake core received. */
interface Sent {
  url: string;
  method: string;
  body: string | undefined;
}

/** One leased call the fake core holds. */
interface Queued {
  target: EngineName;
  body: Record<string, unknown>;
}

/** A neutral request for a target. */
function neutral(target: EngineName): NeutralRequest {
  return { v: 2, target, task_class: "test", system: "system", user: "hello", images: [], temperature: null, max_tokens: 10 };
}

/** A call the core queues for a target, leased to LEASE. */
function queuedCall(target: EngineName): Queued {
  return { target, body: { id: 7, lease_expires_at: LEASE, request: JSON.stringify(neutral(target)), route: LEVEL_ROUTE } };
}

/**
 * Fake core: GET /relay/next answers the oldest queued call whose target is asked for (204 when none),
 * and every other request answers 204. The test pushes calls into pending at any time.
 */
function fakeCore() {
  const pending: Queued[] = [];
  const sent: Sent[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    sent.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
    const parsed = new URL(url);
    if (parsed.pathname !== "/relay/next") return new Response(null, { status: 204 });
    const wanted = parsed.searchParams.getAll("target");
    const index = pending.findIndex((call) => wanted.includes(call.target));
    if (index === -1) return new Response(null, { status: 204 });
    const [call] = pending.splice(index, 1);
    return call === undefined ? new Response(null, { status: 204 }) : Response.json(call.body);
  });
  return { pending, sent, fetchImpl };
}

/** Fake local engine: lists one model and answers chat with LOCAL_ANSWER. */
function fakeEngineFetch() {
  return vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    if (String(input).endsWith("/v1/models")) return Response.json({ data: [{ id: "local-model" }] });
    return Response.json({
      choices: [{ message: { content: LOCAL_ANSWER } }],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    });
  });
}

/** A fake alarms API: the test fires a named alarm to run the listeners wireRelayAlarm added. */
function fakeAlarms(): { alarms: RelayAlarmsApi; fire(name: string): void } {
  const listeners: Array<(alarm: { name: string }) => void> = [];
  const alarms = {
    create(): void {},
    onAlarm: {
      addListener(listener: (alarm: { name: string }) => void): void {
        listeners.push(listener);
      },
    },
  } satisfies RelayAlarmsApi;
  return {
    alarms,
    fire(name: string): void {
      for (const listener of listeners) listener({ name });
    },
  };
}

/** Relay deps over the fake core and the fake engine; the local host is the default unless given. */
async function setup(localHost: string | null, granted: boolean) {
  const storage = memoryArea();
  const settings = localHost === null ? DEFAULT_LOCAL_MODEL_SETTINGS : { ...DEFAULT_LOCAL_MODEL_SETTINGS, host: localHost };
  await saveLocalModelSettings(storage, settings);
  const core = fakeCore();
  const engineFetch = fakeEngineFetch();
  const auth = { accessToken: async () => "tok-user", refresh: async () => null };
  const deps: RelayDeps = {
    signedInSession: async () => SESSION,
    relayFor: (baseUrl) => relayApi(new CoreClient({ baseUrl, auth, timeoutMs: 1000, fetchImpl: core.fetchImpl })),
    engine: {
      fetch: engineFetch,
      storage,
      permissions: { contains: async () => granted },
      clock: { now: () => 1000 },
      cache: { model: {} },
    },
  };
  return { deps, core, storage, engineFetch };
}

/** The POST calls the core saw: the URL and the parsed JSON body. */
function posts(sent: Sent[]): Array<{ url: string; body: unknown }> {
  return sent
    .filter((s) => s.method === "POST")
    .map((s) => ({ url: s.url, body: JSON.parse(String(s.body)) as unknown }));
}

describe("the relay loop restarts from the alarm and answers a call queued while suspended", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers the queued call with the fake local model result after the alarm restarts the loop", async () => {
    // Arrange
    const { deps, core } = await setup(null, true);
    const alarms = fakeAlarms();
    const loops: RelayLoop[] = [];
    const onError = vi.fn();
    const startIfIdle = (): void => {
      const last = loops[loops.length - 1];
      if (last === undefined || !last.isRunning()) loops.push(startRelayLoop(deps, RELAY_POLL_MS, onError, () => Promise.resolve(1)));
    };
    wireRelayAlarm(alarms.alarms, startIfIdle);
    // The worker starts the loop once when it boots, as the background does.
    startIfIdle();
    // Simulate a suspended worker: stop the loop and let its last pass end, with no call queued yet.
    await vi.advanceTimersByTimeAsync(RELAY_POLL_MS);
    loops[loops.length - 1]?.stop();
    await vi.advanceTimersByTimeAsync(RELAY_POLL_MS * 2);
    core.pending.push(queuedCall("local"));
    // Act
    alarms.fire(RELAY_ALARM_NAME);
    await vi.waitFor(() => {
      expect(posts(core.sent)).toHaveLength(1);
    });
    // Assert
    const [result] = posts(core.sent);
    expect(result?.url.startsWith(`${CORE}/relay/7/result`)).toBe(true);
    expect(result?.body).toMatchObject({ result: { engine: "local", text: LOCAL_ANSWER } });
    expect(onError).not.toHaveBeenCalled();
    loops[loops.length - 1]?.stop();
  });
});

describe("a not-granted non-loopback local host names the missing local permission", () => {
  it("posts no_engine, saves local_permission as the missing note, and never fetches the host", async () => {
    // Arrange
    const { deps, core, storage, engineFetch } = await setup(UNGRANTED_HOST, false);
    core.pending.push(queuedCall("local"));
    // Act
    const pass = await relayPass(deps);
    // Assert
    expect(pass).toBe("served");
    expect(posts(core.sent)).toEqual([
      { url: `${CORE}/relay/7/fail?lease_expires_at=2026-12-09T10%3A00%3A00%2B00%3A00`, body: { reason: "no_engine", attempts: [{ tier: "low", reason: "no_key" }] } },
    ]);
    expect(await loadEngineMissing(storage)).toBe("local_permission");
    expect(engineFetch).not.toHaveBeenCalled();
  });
});
