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

/** A fake port: records the pings and the disconnects. */
function fakePort(name: string) {
  const pings: unknown[] = [];
  let disconnects = 0;
  const port = {
    name,
    postMessage(message: { type: "ping" }): void {
      pings.push(message);
    },
    disconnect(): void {
      disconnects += 1;
    },
  } satisfies KeepalivePort & { name: string };
  return {
    port,
    pings,
    disconnects: () => disconnects,
  };
}

/** Fake timers: setInterval stores the handler, clearInterval removes it, and `fire` runs every stored handler. */
function fakeTimers() {
  const handlers = new Map<number, () => void>();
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
  };
  return {
    timers,
    delays,
    intervals: () => handlers.size,
    fire(): void {
      for (const handler of [...handlers.values()]) handler();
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
});
