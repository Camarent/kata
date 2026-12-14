import { describe, expect, it, vi } from "vitest";
import { RELAY_ALARM_NAME, RELAY_ALARM_PERIOD_MINUTES } from "../src/config";
import { type RelayAlarmsApi, wireRelayAlarm } from "../src/relayKeepalive";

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
