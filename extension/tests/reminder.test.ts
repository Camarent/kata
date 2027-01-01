import { describe, expect, it } from "vitest";
import {
  DEFAULT_REMINDER_SETTINGS,
  DEFAULT_REMINDER_STATE,
  REMINDER_SETTINGS_KEY,
  fireReminder,
  gapDays,
  loadReminderSettings,
  markActed,
  nextReminderAt,
  REMINDER_STATE_KEY,
  type ReminderSettings,
  type ReminderState,
} from "../src/reminder";
import type { StorageArea } from "../src/tokenStore";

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

/** A local date-time, built from its parts so the tests hold in any time zone. */
function local(day: number, hours: number, minutes = 0): number {
  return new Date(2027, 0, day, hours, minutes).getTime();
}

const ON_AT_NINE: ReminderSettings = { on: true, time: "09:00" };

describe("gapDays", () => {
  it.each([
    [0, 1],
    [1, 1],
    [2, 2],
    [3, 2],
    [4, 7],
    [9, 7],
  ])("gap_for_ignored_%i_is_%i_days", (ignored, days) => {
    expect(gapDays(ignored)).toBe(days);
  });
});

describe("nextReminderAt", () => {
  it("returns_null_when_reminders_are_off", () => {
    const next = nextReminderAt({ on: false, time: "09:00" }, DEFAULT_REMINDER_STATE, local(4, 8));
    expect(next).toBeNull();
  });

  it("fires_today_at_the_settings_time_when_nothing_was_shown", () => {
    const next = nextReminderAt(ON_AT_NINE, DEFAULT_REMINDER_STATE, local(4, 8));
    expect(next).toBe(local(4, 9));
  });

  it("fires_at_now_when_the_settings_time_already_passed_and_nothing_was_shown", () => {
    const now = local(4, 10);
    expect(nextReminderAt(ON_AT_NINE, DEFAULT_REMINDER_STATE, now)).toBe(now);
  });

  it("fires_the_next_local_day_after_a_shown_reminder", () => {
    const state: ReminderState = { lastShownAt: local(4, 9, 5), ignored: 0, lastActedAt: null };
    expect(nextReminderAt(ON_AT_NINE, state, local(4, 9, 6))).toBe(local(5, 9));
  });

  it("fires_two_days_after_a_shown_reminder_when_two_are_ignored", () => {
    const state: ReminderState = { lastShownAt: local(4, 9), ignored: 2, lastActedAt: null };
    expect(nextReminderAt(ON_AT_NINE, state, local(5, 8))).toBe(local(6, 9));
  });

  it("fires_seven_days_after_a_shown_reminder_when_four_are_ignored", () => {
    const state: ReminderState = { lastShownAt: local(4, 9), ignored: 4, lastActedAt: null };
    expect(nextReminderAt(ON_AT_NINE, state, local(5, 8))).toBe(local(11, 9));
  });

  it("fires_at_now_when_the_due_time_passed_while_the_worker_was_away", () => {
    const state: ReminderState = { lastShownAt: local(4, 9), ignored: 0, lastActedAt: null };
    const now = local(7, 15);
    expect(nextReminderAt(ON_AT_NINE, state, now)).toBe(now);
  });

  it.each([
    ["after", local(7, 15), local(8, 9)],
    ["before", local(7, 7), local(7, 9)],
  ])("waits_for_the_settings_time_when_the_user_acted_late_%s_it_today", (_side, now, next) => {
    const state: ReminderState = { lastShownAt: local(4, 9), ignored: 0, lastActedAt: now };
    expect(nextReminderAt(ON_AT_NINE, state, now)).toBe(next);
  });
});

describe("fireReminder", () => {
  it("shows_nothing_when_reminders_are_off", () => {
    const fire = fireReminder({ on: false, time: "09:00" }, DEFAULT_REMINDER_STATE, local(4, 9));
    expect(fire.show).toBe(false);
    expect(fire.state).toBe(DEFAULT_REMINDER_STATE);
  });

  it("shows_and_records_the_first_reminder", () => {
    const fire = fireReminder(ON_AT_NINE, DEFAULT_REMINDER_STATE, local(4, 9));
    expect(fire.show).toBe(true);
    expect(fire.state).toEqual({ lastShownAt: local(4, 9), ignored: 0, lastActedAt: null });
  });

  it("shows_nothing_a_second_time_on_the_same_local_day", () => {
    const shown: ReminderState = { lastShownAt: local(4, 9), ignored: 0, lastActedAt: null };
    const fire = fireReminder(ON_AT_NINE, shown, local(4, 18));
    expect(fire.show).toBe(false);
    expect(fire.state).toBe(shown);
  });

  it("counts_a_shown_reminder_with_no_action_as_ignored_at_the_next_fire", () => {
    const shown: ReminderState = { lastShownAt: local(4, 9), ignored: 0, lastActedAt: null };
    const fire = fireReminder(ON_AT_NINE, shown, local(5, 9));
    expect(fire.show).toBe(true);
    expect(fire.state.ignored).toBe(1);
  });

  it("keeps_the_ignored_count_when_the_last_shown_reminder_was_acted_on", () => {
    const shown: ReminderState = { lastShownAt: local(4, 9), ignored: 1, lastActedAt: local(4, 9, 30) };
    const fire = fireReminder(ON_AT_NINE, shown, local(5, 9));
    expect(fire.show).toBe(true);
    expect(fire.state.ignored).toBe(1);
  });
});

describe("markActed", () => {
  it("sets_ignored_back_to_0_and_records_the_action_time", async () => {
    const area = memoryArea();
    const state: ReminderState = { lastShownAt: local(4, 9), ignored: 3, lastActedAt: null };
    await area.set({ [REMINDER_STATE_KEY]: state });
    await markActed(area, local(5, 10));
    const stored = await area.get(REMINDER_STATE_KEY);
    expect(stored[REMINDER_STATE_KEY]).toEqual({ lastShownAt: local(4, 9), ignored: 0, lastActedAt: local(5, 10) });
  });
});

describe("loadReminderSettings", () => {
  it("reads_off_when_nothing_is_stored", async () => {
    expect(await loadReminderSettings(memoryArea())).toEqual(DEFAULT_REMINDER_SETTINGS);
  });

  it("reads_the_stored_settings", async () => {
    const area = memoryArea();
    await area.set({ [REMINDER_SETTINGS_KEY]: ON_AT_NINE });
    expect(await loadReminderSettings(area)).toEqual(ON_AT_NINE);
  });

  it("reads_off_when_the_stored_time_is_not_HH_MM", async () => {
    const area = memoryArea();
    await area.set({ [REMINDER_SETTINGS_KEY]: { on: true, time: "9am" } });
    expect(await loadReminderSettings(area)).toEqual(DEFAULT_REMINDER_SETTINGS);
  });
});
