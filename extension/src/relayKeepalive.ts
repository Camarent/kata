/**
 * Wake-up for the relay loop: a chrome.alarms alarm fires every period and restarts the loop
 * when Chrome suspended the service worker. Alarms with other names are ignored.
 */

import { RELAY_ALARM_NAME, RELAY_ALARM_PERIOD_MINUTES } from "./config";

/** The part of the alarms API the wake-up uses. */
export interface RelayAlarmsApi {
  create(name: string, info: { periodInMinutes: number }): void;
  onAlarm: { addListener(listener: (alarm: { name: string }) => void): void };
}

/** Creates the relay wake-up alarm and calls startIfIdle each time it fires. */
export function wireRelayAlarm(alarms: RelayAlarmsApi, startIfIdle: () => void): void {
  alarms.create(RELAY_ALARM_NAME, { periodInMinutes: RELAY_ALARM_PERIOD_MINUTES });
  alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RELAY_ALARM_NAME) startIfIdle();
  });
}
