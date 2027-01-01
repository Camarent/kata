import {
  fireReminder,
  loadReminderSettings,
  loadReminderState,
  markActed,
  nextReminderAt,
  REMINDER_SETTINGS_KEY,
  REMINDER_STATE_KEY,
  saveReminderState,
} from "./reminder";
import type { StorageArea } from "./tokenStore";

/** Name of the one-shot chrome.alarms alarm that fires the next reminder. */
export const REMINDER_ALARM_NAME = "kata-reminder";
/** Id of the reminder notification; the click listener acts on this id only. */
export const REMINDER_NOTIFICATION_ID = "kata-reminder";
/** Wait before trying again when a due reminder cannot be shown now (exam mode on, or no notifications API). */
const RETRY_DELAY_MS = 15 * 60 * 1000;
/** Side panel page a click opens, relative to the extension root. */
const SIDEPANEL_PAGE = "sidepanel.html";
/** Notification icon as a data URL, so no file ships. shortcut: 1x1 placeholder PNG, upgrade: the extension icon once one is bundled. */
const REMINDER_ICON_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const REMINDER_TITLE = "kata";
const REMINDER_MESSAGE = "Time for your daily review.";

/** The part of chrome.alarms the reminder uses. */
export interface ReminderAlarmsApi {
  create(name: string, info: { when: number }): void;
  clear(name: string): void;
  get(name: string): Promise<{ name: string } | undefined>;
  onAlarm: { addListener(listener: (alarm: { name: string }) => void): void };
}

/** The part of chrome.notifications the reminder uses. */
export interface ReminderNotificationsApi {
  create(id: string, options: { type: "basic"; iconUrl: string; title: string; message: string }): void;
  clear(id: string): void;
  onClicked: { addListener(listener: (id: string) => void): void };
}

/** The part of chrome.storage.onChanged the reminder uses. */
export interface ReminderStorageChanges {
  addListener(listener: (changes: Record<string, unknown>) => void): void;
}

/** Everything the reminder touches, passed in by the service worker entry. */
export interface ReminderApi {
  alarms: ReminderAlarmsApi;
  storage: StorageArea;
  storageChanges: ReminderStorageChanges;
  /** Absent until the notifications permission is granted. Read at each use, so a later grant is seen. */
  notifications?: ReminderNotificationsApi;
  permissions: { onAdded: { addListener(listener: () => void): void } };
  runtime: { getURL(path: string): string };
  tabs: { create(info: { url: string }): void };
  isExamOn(): boolean;
}

/**
 * Wires the daily reminder: arms its alarm at start when missing, shows the reminder when the alarm fires,
 * re-arms on a settings or reminder-state change, and on a click marks the reminder acted, clears it and opens the side panel.
 * Alarms with other names are ignored.
 */
export function wireReminderBackground(api: ReminderApi, now: () => number): void {
  let clickAttached = false;
  const attachClick = (): void => {
    const notifications = api.notifications;
    if (clickAttached || notifications === undefined) return;
    clickAttached = true;
    notifications.onClicked.addListener((id) => {
      if (id !== REMINDER_NOTIFICATION_ID) return;
      notifications.clear(id);
      markActed(api.storage, now()).catch((err: unknown) => console.error(err));
      api.tabs.create({ url: api.runtime.getURL(SIDEPANEL_PAGE) });
    });
  };

  api.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== REMINDER_ALARM_NAME) return;
    fireDue(api, now).catch((err: unknown) => console.error(err));
  });
  api.storageChanges.addListener((changes) => {
    if (!(REMINDER_SETTINGS_KEY in changes) && !(REMINDER_STATE_KEY in changes)) return;
    armReminder(api, now).catch((err: unknown) => console.error(err));
  });
  attachClick();
  api.permissions.onAdded.addListener(attachClick);
  armIfMissing(api, now).catch((err: unknown) => console.error(err));
}

/** Sets the alarm to the next reminder time, or clears it when reminders are off. */
async function armReminder(api: ReminderApi, now: () => number): Promise<void> {
  const settings = await loadReminderSettings(api.storage);
  const state = await loadReminderState(api.storage);
  const when = nextReminderAt(settings, state, now());
  if (when === null) api.alarms.clear(REMINDER_ALARM_NAME);
  else api.alarms.create(REMINDER_ALARM_NAME, { when });
}

/** Arms the alarm only when Chrome holds none, so a worker restart keeps the armed time. */
async function armIfMissing(api: ReminderApi, now: () => number): Promise<void> {
  if ((await api.alarms.get(REMINDER_ALARM_NAME)) === undefined) await armReminder(api, now);
}

/** Handles one fire: shows the reminder when it is due and allowed, then arms the next one. */
async function fireDue(api: ReminderApi, now: () => number): Promise<void> {
  const moment = now();
  const settings = await loadReminderSettings(api.storage);
  if (!settings.on) {
    api.alarms.clear(REMINDER_ALARM_NAME);
    return;
  }
  const notifications = api.notifications;
  if (api.isExamOn() || notifications === undefined) {
    api.alarms.create(REMINDER_ALARM_NAME, { when: moment + RETRY_DELAY_MS });
    return;
  }
  const state = await loadReminderState(api.storage);
  const fire = fireReminder(settings, state, moment);
  if (fire.show) {
    await saveReminderState(api.storage, fire.state);
    notifications.create(REMINDER_NOTIFICATION_ID, {
      type: "basic",
      iconUrl: REMINDER_ICON_URL,
      title: REMINDER_TITLE,
      message: REMINDER_MESSAGE,
    });
  }
  await armReminder(api, now);
}
