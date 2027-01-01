import { describe, expect, it } from "vitest";
import {
  REMINDER_ALARM_NAME,
  REMINDER_NOTIFICATION_ID,
  wireReminderBackground,
  type ReminderApi,
  type ReminderNotificationsApi,
} from "../src/reminderBackground";
import { REMINDER_SETTINGS_KEY, REMINDER_STATE_KEY, type ReminderSettings } from "../src/reminder";
import type { StorageArea } from "../src/tokenStore";

/** A local date-time, built from its parts so the tests hold in any time zone. */
function local(day: number, hours: number, minutes = 0): number {
  return new Date(2027, 0, day, hours, minutes).getTime();
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ON_AT_NINE: ReminderSettings = { on: true, time: "09:00" };

/** In-memory storage area with the StorageArea shape. */
function memoryArea(): StorageArea {
  const items = new Map<string, unknown>();
  return {
    async get(key) {
      return items.has(key) ? { [key]: items.get(key) } : {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) items.set(key, value);
    },
    async remove(key) {
      items.delete(key);
    },
  };
}

/** Lets the promise chains of the last call finish: the fakes resolve in microtasks, so one macrotask turn is enough. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * A fake chrome for the reminder: alarms, notifications, permissions, tabs and storage change events.
 * The clock is a plain number the test moves.
 */
function makeWorld(startAt: number, settings: ReminderSettings | null) {
  const world = {
    clock: startAt,
    examOn: false,
    storage: memoryArea(),
    created: [] as { name: string; when: number }[],
    cleared: [] as string[],
    existingAlarm: undefined as { name: string } | undefined,
    alarmListeners: [] as ((alarm: { name: string }) => void)[],
    shown: [] as { id: string; iconUrl: string }[],
    clearedNotifications: [] as string[],
    clickListeners: [] as ((id: string) => void)[],
    tabsCreated: [] as { url: string }[],
    permissionListeners: [] as (() => void)[],
    storageListeners: [] as ((changes: Record<string, unknown>) => void)[],
  };
  if (settings !== null) void world.storage.set({ [REMINDER_SETTINGS_KEY]: settings });
  const api: ReminderApi = {
    alarms: {
      create: (name, info) => world.created.push({ name, when: info.when }),
      clear: (name) => world.cleared.push(name),
      get: async () => world.existingAlarm,
      onAlarm: { addListener: (listener) => world.alarmListeners.push(listener) },
    },
    storage: world.storage,
    storageChanges: { addListener: (listener) => world.storageListeners.push(listener) },
    permissions: { onAdded: { addListener: (listener) => world.permissionListeners.push(listener) } },
    runtime: { getURL: (path) => `chrome-extension://test/${path}` },
    tabs: { create: (info) => world.tabsCreated.push(info) },
    isExamOn: () => world.examOn,
  };
  const notifications: ReminderNotificationsApi = {
    create: (id, options) => world.shown.push({ id, iconUrl: options.iconUrl }),
    clear: (id) => world.clearedNotifications.push(id),
    onClicked: { addListener: (listener) => world.clickListeners.push(listener) },
  };
  return {
    world,
    api,
    notifications,
    wire: () => wireReminderBackground(api, () => world.clock),
    fireAlarm: (name: string) => {
      for (const listener of world.alarmListeners) listener({ name });
      return settle();
    },
    click: (id: string) => {
      for (const listener of world.clickListeners) listener(id);
      return settle();
    },
  };
}

describe("wireReminderBackground arming", () => {
  it("arms_the_reminder_at_start_when_no_alarm_exists", async () => {
    const test = makeWorld(local(4, 8), ON_AT_NINE);
    test.wire();
    await settle();
    expect(test.world.created).toEqual([{ name: REMINDER_ALARM_NAME, when: local(4, 9) }]);
  });

  it("keeps_the_existing_alarm_at_start", async () => {
    const test = makeWorld(local(4, 8), ON_AT_NINE);
    test.world.existingAlarm = { name: REMINDER_ALARM_NAME };
    test.wire();
    await settle();
    expect(test.world.created).toEqual([]);
  });

  it("clears_the_alarm_at_start_when_reminders_are_off", async () => {
    const test = makeWorld(local(4, 8), { on: false, time: "09:00" });
    test.wire();
    await settle();
    expect(test.world.cleared).toEqual([REMINDER_ALARM_NAME]);
  });

  it("arms_again_on_a_settings_change", async () => {
    const test = makeWorld(local(4, 8), null);
    test.wire();
    await settle();
    const next: ReminderSettings = { on: true, time: "10:00" };
    await test.world.storage.set({ [REMINDER_SETTINGS_KEY]: next });
    for (const listener of test.world.storageListeners) listener({ [REMINDER_SETTINGS_KEY]: { newValue: next } });
    await settle();
    expect(test.world.created.at(-1)).toEqual({ name: REMINDER_ALARM_NAME, when: local(4, 10) });
  });
});

describe("wireReminderBackground fire", () => {
  it("shows_the_reminder_with_a_data_URL_icon_and_arms_the_next_local_day", async () => {
    const test = makeWorld(local(4, 8), ON_AT_NINE);
    test.api.notifications = test.notifications;
    test.wire();
    await settle();
    test.world.clock = local(4, 9);
    await test.fireAlarm(REMINDER_ALARM_NAME);
    expect(test.world.shown).toHaveLength(1);
    expect(test.world.shown[0]?.id).toBe(REMINDER_NOTIFICATION_ID);
    expect(test.world.shown[0]?.iconUrl).toMatch(/^data:image\/png;base64,/);
    expect(test.world.created.at(-1)).toEqual({ name: REMINDER_ALARM_NAME, when: local(5, 9) });
  });

  it("ignores_alarms_with_other_names", async () => {
    const test = makeWorld(local(4, 8), ON_AT_NINE);
    test.api.notifications = test.notifications;
    test.wire();
    await test.fireAlarm("relay-keepalive");
    expect(test.world.shown).toEqual([]);
  });

  it("shows_nothing_and_clears_the_alarm_when_reminders_are_off", async () => {
    const test = makeWorld(local(4, 8), { on: false, time: "09:00" });
    test.api.notifications = test.notifications;
    test.wire();
    await settle();
    test.world.clock = local(4, 9);
    await test.fireAlarm(REMINDER_ALARM_NAME);
    expect(test.world.shown).toEqual([]);
    expect(test.world.cleared).toContain(REMINDER_ALARM_NAME);
  });

  it("shows_nothing_and_does_not_throw_without_a_notifications_object", async () => {
    const test = makeWorld(local(4, 8), ON_AT_NINE);
    test.wire();
    await settle();
    test.world.clock = local(4, 9);
    await test.fireAlarm(REMINDER_ALARM_NAME);
    expect(test.world.shown).toEqual([]);
    expect(test.world.created.at(-1)).toEqual({ name: REMINDER_ALARM_NAME, when: local(4, 9) + FIFTEEN_MINUTES_MS });
  });

  it("shows_nothing_while_exam_mode_is_on_and_tries_again_later", async () => {
    const test = makeWorld(local(4, 8), ON_AT_NINE);
    test.api.notifications = test.notifications;
    test.wire();
    await settle();
    test.world.clock = local(4, 9);
    test.world.examOn = true;
    await test.fireAlarm(REMINDER_ALARM_NAME);
    expect(test.world.shown).toEqual([]);
    expect(test.world.created.at(-1)).toEqual({ name: REMINDER_ALARM_NAME, when: local(4, 9) + FIFTEEN_MINUTES_MS });
  });
});

describe("wireReminderBackground click", () => {
  it("attaches_the_click_listener_after_the_permission_is_added", async () => {
    const test = makeWorld(local(4, 8), ON_AT_NINE);
    test.wire();
    expect(test.world.clickListeners).toHaveLength(0);
    test.api.notifications = test.notifications;
    for (const listener of test.world.permissionListeners) listener();
    expect(test.world.clickListeners).toHaveLength(1);
  });

  it("clears_the_notification_marks_acted_and_opens_the_side_panel", async () => {
    const test = makeWorld(local(4, 8), ON_AT_NINE);
    test.api.notifications = test.notifications;
    test.wire();
    await settle();
    test.world.clock = local(4, 9);
    await test.fireAlarm(REMINDER_ALARM_NAME);
    test.world.clock = local(4, 9, 30);
    await test.click(REMINDER_NOTIFICATION_ID);
    expect(test.world.clearedNotifications).toEqual([REMINDER_NOTIFICATION_ID]);
    expect(test.world.tabsCreated).toEqual([{ url: "chrome-extension://test/sidepanel.html" }]);
    const stored = await test.world.storage.get(REMINDER_STATE_KEY);
    expect(stored[REMINDER_STATE_KEY]).toEqual({ lastShownAt: local(4, 9), ignored: 0, lastActedAt: local(4, 9, 30) });
  });

  it("ignores_clicks_on_other_notifications", async () => {
    const test = makeWorld(local(4, 8), ON_AT_NINE);
    test.api.notifications = test.notifications;
    test.wire();
    await test.click("some-other-notification");
    expect(test.world.clearedNotifications).toEqual([]);
    expect(test.world.tabsCreated).toEqual([]);
  });
});
