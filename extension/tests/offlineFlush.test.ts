import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CoreAuthError, CoreOfflineError } from "../src/coreClient";
import { createBackend } from "../src/backgroundBackend";
import { relayAlarmTick, wireRelayAlarmFlush } from "../src/background";
import type { RelayAlarmsApi } from "../src/relayKeepalive";
import { OfflineQueue, type QueuedMark } from "../src/offlineQueue";
import { linkProbe } from "../src/sidepanelLink";
import { bootPanel, type PanelChromeLike } from "../src/sidepanelBoot";
import type { ChromeLike, PanelMessage, PanelReply } from "../src/messages";
import type { PanelState } from "../src/sidepanelState";
import type { StorageArea } from "../src/tokenStore";
import { LINK_PROBE_INTERVAL_MS, RELAY_ALARM_NAME } from "../src/config";
import { coreReply } from "./helpers/coreMocks";

const QUEUE_KEY = "kata.markQueue";
const SESSION_KEY = "kata.session";
const OIDC_KEY = "kata.oidc";
const BASE_URL = "http://localhost:8000";

/** In-memory StorageArea. Each test makes its own, so no state is shared. */
function memoryArea(initial: Record<string, unknown>): StorageArea & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>(Object.entries(initial));
  return {
    data,
    async get(key: string) {
      return data.has(key) ? { [key]: data.get(key) } : {};
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) data.set(k, v);
    },
    async remove(key: string) {
      data.delete(key);
    },
  };
}

const topic = (id: number): QueuedMark => ({ kind: "topic", id, state: "known" });

/** Fake mark sink: each send throws what `error()` returns (null sends), and records the ids sent. */
function markSink(error: () => Error | null) {
  const sent: number[] = [];
  const send = async (id: number): Promise<void> => {
    const err = error();
    if (err) throw err;
    sent.push(id);
  };
  return {
    sent,
    client: {
      setKnown: async (topicId: number) => send(topicId),
      setConceptMark: async (conceptId: number) => send(conceptId),
    },
  };
}

const HEALTH_OK = { status: "ok", checks: { db: true, migrations: true }, cloud_usage: {} } as const;
const health = (up: boolean): Response =>
  up
    ? coreReply("GET /v1/health/deep", HEALTH_OK)
    : new Response(JSON.stringify({ status: "fail", checks: { db: false } }), { status: 503 });

describe("queued marks go out when the server answers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("two marks queued while down are sent on the next up probe, with no toolbar click, and the count reads 0", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const downSink = markSink(() => new CoreOfflineError("offline"));
    const queued = new OfflineQueue(area, downSink.client);
    await queued.markKnown(1);
    await queued.markKnown(2);
    let serverUp = false;
    const fetchFn = vi.fn<typeof fetch>(async () => health(serverUp));
    const upSink = markSink(() => null);
    const state: PanelState = { session: { baseUrl: BASE_URL }, status: { kind: "idle" } };
    const draw = vi.fn<() => void>();
    const probe = linkProbe({
      state,
      area,
      draw,
      fetchFn,
      flush: () => new OfflineQueue(area, upSink.client).flush(),
    });

    await probe.run();
    expect(state.link).toEqual({ serverUp: false, unsynced: 2 });
    serverUp = true;
    probe.start();
    await vi.advanceTimersByTimeAsync(LINK_PROBE_INTERVAL_MS);
    probe.stop();

    expect(upSink.sent).toEqual([1, 2]);
    expect(state.link).toEqual({ serverUp: true, unsynced: 0 });
  });
});

describe("the panel asks the background to flush", () => {
  let root: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement("main");
    document.body.append(root);
  });
  afterEach(() => {
    root.remove();
    vi.useRealTimers();
  });

  it("server down then up: the panel sends panel:flush on its own and the queued marks are sent", async () => {
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
      [OIDC_KEY]: { accessToken: "acc", refreshToken: "ref", expiresAt: Date.now() + 3600_000 },
      [QUEUE_KEY]: [topic(1), topic(2)],
    });
    let serverUp = false;
    const sent: number[] = [];
    const upSink = markSink(() => null);
    const sendMessage = vi.fn(async (message: PanelMessage): Promise<PanelReply> => {
      if (message.type !== "panel:flush") return { ok: true, data: [] };
      const result = await new OfflineQueue(area, upSink.client).flush();
      sent.push(...upSink.sent);
      return { ok: true, data: result };
    });
    const api: PanelChromeLike = {
      runtime: { sendMessage },
      storage: { local: area },
      permissions: {
        request: async () => true,
        contains: async () => true,
        remove: async () => true,
        onRemoved: { addListener: () => undefined },
      },
      tabs: { query: async () => [] },
      fetchFn: vi.fn<typeof fetch>(async () => health(serverUp)),
    };
    await bootPanel(root, api);
    await vi.advanceTimersByTimeAsync(0);
    expect(sendMessage).not.toHaveBeenCalledWith({ type: "panel:flush" });

    serverUp = true;
    await vi.advanceTimersByTimeAsync(LINK_PROBE_INTERVAL_MS);
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith({ type: "panel:flush" }));

    expect(sent).toEqual([1, 2]);
    expect(area.data.get(QUEUE_KEY)).toEqual([]);
  });
});

describe("the background sends queued marks", () => {
  it("the relay alarm tick restarts the relay and sends queued marks with the panel closed", async () => {
    const startRelay = vi.fn<() => void>();
    const flush = vi.fn<() => Promise<unknown>>(async () => null);
    relayAlarmTick(startRelay, flush);
    expect(startRelay).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("the relay alarm wiring flushes queued marks each time the relay alarm fires", () => {
    const listeners: Array<(alarm: { name: string }) => void> = [];
    const alarms: RelayAlarmsApi = {
      create: vi.fn<RelayAlarmsApi["create"]>(),
      onAlarm: { addListener: (listener) => listeners.push(listener) },
    };
    const startRelay = vi.fn<() => void>();
    const flush = vi.fn<() => Promise<unknown>>(async () => null);
    wireRelayAlarmFlush(alarms, startRelay, flush);
    expect(alarms.create).toHaveBeenCalledWith(RELAY_ALARM_NAME, expect.any(Object));

    listeners.forEach((listener) => listener({ name: "some-other-alarm" }));
    expect(flush).not.toHaveBeenCalled();

    listeners.forEach((listener) => listener({ name: RELAY_ALARM_NAME }));
    expect(startRelay).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("concurrent flush calls send each queued mark once", async () => {
    const area = memoryArea({
      [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" },
      [QUEUE_KEY]: [topic(1), topic(2)],
    });
    const posts: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      if (init?.method === "PUT") posts.push(String(input));
      await gate;
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    const api = { tabs: {}, runtime: {} } as unknown as ChromeLike;
    const backend = createBackend(api, area, fetchImpl);

    const first = backend.flush();
    const second = backend.flush();
    release();
    await Promise.all([first, second]);

    expect(posts).toHaveLength(2);
    expect(new Set(posts).size).toBe(2);
  });
});

describe("an auth error keeps queued marks", () => {
  it("the probe logs the failed flush, leaves the marks queued and does not reject", async () => {
    const area = memoryArea({ [SESSION_KEY]: { baseUrl: BASE_URL, token: "tok" } });
    const sink = markSink(() => new CoreOfflineError("offline"));
    await new OfflineQueue(area, sink.client).markKnown(7);
    const authSink = markSink(() => new CoreAuthError("expired"));
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const state: PanelState = { session: { baseUrl: BASE_URL }, status: { kind: "idle" } };
    const probe = linkProbe({
      state,
      area,
      draw: () => undefined,
      fetchFn: vi.fn<typeof fetch>(async () => health(true)),
      flush: () => new OfflineQueue(area, authSink.client).flush(),
    });

    await expect(probe.run()).resolves.toBeUndefined();

    expect(state.link).toEqual({ serverUp: true, unsynced: 1 });
    expect(errorLog).toHaveBeenCalledTimes(1);
    errorLog.mockRestore();
  });
});
