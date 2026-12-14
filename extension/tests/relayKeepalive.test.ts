import { describe, expect, it, vi } from "vitest";
import { KEEPALIVE_PORT_NAME, PANEL_PING_MS, RELAY_ALARM_NAME, RELAY_ALARM_PERIOD_MINUTES } from "../src/config";
import {
  type KeepalivePort,
  type KeepaliveTimers,
  type RelayAlarmsApi,
  startPanelKeepalive,
  wireKeepalivePort,
  wireRelayAlarm,
} from "../src/relayKeepalive";

const DECOY_ALARM = "some-other-alarm";

/** A fake alarms API that records the created alarms and lets the test fire listeners. */
function fakeAlarms(): {
  alarms: RelayAlarmsApi;
  created: { name: string; info: { periodInMinutes: number } }[];
  fire(name: string): void;
} {
  const created: { name: string; info: { periodInMinutes: number } }[] = [];
  const listeners: ((alarm: { name: string }) => void)[] = [];
  const alarms = {
    create(name: string, info: { periodInMinutes: number }): void {
      created.push({ name, info });
    },
    onAlarm: {
      addListener(listener: (alarm: { name: string }) => void): void {
        listeners.push(listener);
      },
    },
  } satisfies RelayAlarmsApi;
  return {
    alarms,
    created,
    fire(name: string): void {
      for (const listener of listeners) listener({ name });
    },
  };
}

describe("wireRelayAlarm", () => {
  it("creates one alarm with the relay name and period", () => {
    const fake = fakeAlarms();
    wireRelayAlarm(fake.alarms, vi.fn());
    expect(fake.created).toEqual([{ name: RELAY_ALARM_NAME, info: { periodInMinutes: RELAY_ALARM_PERIOD_MINUTES } }]);
  });

  it("restarts the loop through startIfIdle when the relay alarm fires", () => {
    const fake = fakeAlarms();
    const startIfIdle = vi.fn();
    wireRelayAlarm(fake.alarms, startIfIdle);
    fake.fire(RELAY_ALARM_NAME);
    expect(startIfIdle).toHaveBeenCalledTimes(1);
  });

  it("ignores alarms with other names", () => {
    const fake = fakeAlarms();
    const startIfIdle = vi.fn();
    wireRelayAlarm(fake.alarms, startIfIdle);
    fake.fire(DECOY_ALARM);
    expect(startIfIdle).not.toHaveBeenCalled();
  });

  it("does not restart the loop before any alarm fires", () => {
    const fake = fakeAlarms();
    const startIfIdle = vi.fn();
    wireRelayAlarm(fake.alarms, startIfIdle);
    expect(startIfIdle).not.toHaveBeenCalled();
  });
});

/** A fake port: records the pings and the disconnects; postMessage throws once the port is gone. */
function fakePort(name: string) {
  const pings: unknown[] = [];
  const disconnectListeners: (() => void)[] = [];
  let disconnects = 0;
  let connected = true;
  const port = {
    name,
    postMessage(message: { type: "ping" }): void {
      if (!connected) throw new Error("postMessage on a disconnected port");
      pings.push(message);
    },
    disconnect(): void {
      disconnects += 1;
      connected = false;
    },
    onDisconnect: {
      addListener(listener: () => void): void {
        disconnectListeners.push(listener);
      },
    },
  } satisfies KeepalivePort & { name: string };
  return {
    port,
    pings,
    disconnects: () => disconnects,
    /** The service worker side goes away: the port fires its disconnect listeners. */
    dropConnection(): void {
      connected = false;
      for (const listener of disconnectListeners) listener();
    },
  };
}

/**
 * Fake timers: setInterval stores the handler, clearInterval removes it, and `fire` runs every stored handler.
 * setTimeout stores a one-shot handler, clearTimeout removes it, and `runTimeouts` runs the stored ones.
 */
function fakeTimers() {
  const handlers = new Map<number, () => void>();
  const timeouts = new Map<number, () => void>();
  const delays: number[] = [];
  let nextId = 1;
  const timers: KeepaliveTimers = {
    setInterval(handler: () => void, delayMs: number): number {
      const id = nextId;
      nextId += 1;
      handlers.set(id, handler);
      delays.push(delayMs);
      return id;
    },
    clearInterval(id: number): void {
      handlers.delete(id);
    },
    setTimeout(handler: () => void, _delayMs: number): number {
      const id = nextId;
      nextId += 1;
      timeouts.set(id, handler);
      return id;
    },
    clearTimeout(id: number): void {
      timeouts.delete(id);
    },
  };
  return {
    timers,
    delays,
    intervals: () => handlers.size,
    pendingTimeouts: () => timeouts.size,
    fire(): void {
      for (const handler of [...handlers.values()]) handler();
    },
    runTimeouts(): void {
      for (const [id, handler] of [...timeouts.entries()]) {
        timeouts.delete(id);
        handler();
      }
    },
  };
}

/** Registers the background port listener on a fake runtime and returns the listener it registered. */
function registeredPortListener(): (port: { name: string }) => void {
  const addListener = vi.fn((_listener: (port: { name: string }) => void) => {});
  wireKeepalivePort({ onConnect: { addListener } });
  expect(addListener).toHaveBeenCalledTimes(1);
  return addListener.mock.calls[0][0];
}

describe("wireKeepalivePort", () => {
  it("ignores a port with another name: it is not disconnected", () => {
    const onConnect = registeredPortListener();
    const foreign = fakePort("some-other-port");
    onConnect(foreign.port);
    expect(foreign.disconnects()).toBe(0);
  });

  it("accepts a keepalive port without disconnecting it", () => {
    const onConnect = registeredPortListener();
    const keepalive = fakePort(KEEPALIVE_PORT_NAME);
    onConnect(keepalive.port);
    expect(keepalive.disconnects()).toBe(0);
  });
});

describe("startPanelKeepalive", () => {
  it("connects once with the keepalive port name and pings each interval", () => {
    const port = fakePort(KEEPALIVE_PORT_NAME);
    const connect = vi.fn((_info: { name: string }) => port.port);
    const clock = fakeTimers();
    startPanelKeepalive({ connect }, clock.timers);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith({ name: KEEPALIVE_PORT_NAME });
    expect(clock.delays).toEqual([PANEL_PING_MS]);
    clock.fire();
    clock.fire();
    expect(port.pings).toEqual([{ type: "ping" }, { type: "ping" }]);
  });

  it("sends no ping after stop, and disconnects the port once", () => {
    const port = fakePort(KEEPALIVE_PORT_NAME);
    const clock = fakeTimers();
    const stop = startPanelKeepalive({ connect: () => port.port }, clock.timers);
    stop();
    clock.fire();
    expect(port.pings).toEqual([]);
    expect(clock.intervals()).toBe(0);
    expect(port.disconnects()).toBe(1);
  });

  it("reconnects through connect when the port disconnects, and pings reach the new port", () => {
    const first = fakePort(KEEPALIVE_PORT_NAME);
    const second = fakePort(KEEPALIVE_PORT_NAME);
    const connect = vi.fn((_info: { name: string }): KeepalivePort => first.port);
    connect.mockReturnValueOnce(first.port).mockReturnValueOnce(second.port);
    const clock = fakeTimers();
    startPanelKeepalive({ connect }, clock.timers);
    first.dropConnection();
    clock.runTimeouts();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect).toHaveBeenLastCalledWith({ name: KEEPALIVE_PORT_NAME });
    expect(() => clock.fire()).not.toThrow();
    expect(first.pings).toEqual([]);
    expect(second.pings).toEqual([{ type: "ping" }]);
  });

  it("does not call connect again before the reconnect delay, even when the port disconnects at once", () => {
    const first = fakePort(KEEPALIVE_PORT_NAME);
    const second = fakePort(KEEPALIVE_PORT_NAME);
    const connect = vi.fn((_info: { name: string }): KeepalivePort => first.port);
    connect.mockReturnValueOnce(first.port).mockReturnValueOnce(second.port);
    const clock = fakeTimers();
    startPanelKeepalive({ connect }, clock.timers);
    first.dropConnection();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(clock.pendingTimeouts()).toBe(1);
    clock.runTimeouts();
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("skips pings while no port is open, without throwing", () => {
    const first = fakePort(KEEPALIVE_PORT_NAME);
    const clock = fakeTimers();
    startPanelKeepalive({ connect: () => first.port }, clock.timers);
    first.dropConnection();
    expect(() => clock.fire()).not.toThrow();
    expect(first.pings).toEqual([]);
  });

  it("does not reconnect after stop, even when the port then disconnects", () => {
    const port = fakePort(KEEPALIVE_PORT_NAME);
    const connect = vi.fn((_info: { name: string }): KeepalivePort => port.port);
    const clock = fakeTimers();
    const stop = startPanelKeepalive({ connect }, clock.timers);
    stop();
    port.dropConnection();
    clock.runTimeouts();
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("cancels a reconnect that is still waiting for its delay when stop runs", () => {
    const first = fakePort(KEEPALIVE_PORT_NAME);
    const connect = vi.fn((_info: { name: string }): KeepalivePort => first.port);
    const clock = fakeTimers();
    const stop = startPanelKeepalive({ connect }, clock.timers);
    first.dropConnection();
    expect(clock.pendingTimeouts()).toBe(1);
    stop();
    expect(clock.pendingTimeouts()).toBe(0);
    clock.runTimeouts();
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
