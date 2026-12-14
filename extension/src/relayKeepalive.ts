/**
 * Wake-up for the relay loop: a chrome.alarms alarm fires every period and restarts the loop
 * when Chrome suspended the service worker. Alarms with other names are ignored.
 */

import {
  KEEPALIVE_PORT_NAME,
  PANEL_PING_MS,
  RECONNECT_DELAY_MS,
  RELAY_ALARM_NAME,
  RELAY_ALARM_PERIOD_MINUTES,
} from "./config";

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

/** The part of a runtime port the keepalive uses: the panel posts pings, disconnects, and hears a disconnect. */
export interface KeepalivePort {
  postMessage(message: { type: "ping" }): void;
  disconnect(): void;
  onDisconnect: { addListener(listener: () => void): void };
}

/** The part of the runtime API the background uses to receive keepalive ports. */
export interface KeepaliveReceiverRuntime {
  onConnect: { addListener(listener: (port: { name: string }) => void): void };
}

/** The part of the runtime API the side panel uses to open a keepalive port. */
export interface KeepaliveSenderRuntime {
  connect(info: { name: string }): KeepalivePort;
}

/** The part of the window timers the panel keepalive uses, so a test passes fake timers. */
export interface KeepaliveTimers {
  setInterval(handler: () => void, delayMs: number): number;
  clearInterval(id: number): void;
  setTimeout(handler: () => void, delayMs: number): number;
  clearTimeout(id: number): void;
}

/**
 * Background side: registers the port listener. The listener leaves every port open; an open keepalive
 * port from the side panel is what keeps the service worker awake.
 */
export function wireKeepalivePort(runtime: KeepaliveReceiverRuntime): void {
  runtime.onConnect.addListener(() => {});
}

/**
 * Side panel side: connects one keepalive port and posts a ping every PANEL_PING_MS to the current port.
 * When the port disconnects (the service worker restarted), it connects again after RECONNECT_DELAY_MS
 * until the returned stop runs. While no port is open, the pings are skipped.
 * The returned stop clears the timers and disconnects the current port.
 */
export function startPanelKeepalive(runtime: KeepaliveSenderRuntime, timers: KeepaliveTimers): () => void {
  let stopped = false;
  let port: KeepalivePort | null = null;
  let reconnectId: number | null = null;
  const open = (): void => {
    reconnectId = null;
    const current = runtime.connect({ name: KEEPALIVE_PORT_NAME });
    port = current;
    current.onDisconnect.addListener(() => {
      if (port !== current) return;
      port = null;
      if (!stopped) reconnectId = timers.setTimeout(open, RECONNECT_DELAY_MS);
    });
  };
  open();
  const timerId = timers.setInterval(() => port?.postMessage({ type: "ping" }), PANEL_PING_MS);
  return () => {
    stopped = true;
    timers.clearInterval(timerId);
    if (reconnectId !== null) timers.clearTimeout(reconnectId);
    const current = port;
    port = null;
    current?.disconnect();
  };
}
