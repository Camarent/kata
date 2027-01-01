import type { StorageArea } from "./tokenStore";

/** Storage key holding the reminder settings as one value. */
export const REMINDER_SETTINGS_KEY = "kata.reminder.settings";
/** Storage key holding the reminder state as one value. */
export const REMINDER_STATE_KEY = "kata.reminder.state";

/** The user's reminder settings. `time` is a local clock time, "HH:MM". */
export interface ReminderSettings {
  readonly on: boolean;
  readonly time: string;
}

/**
 * What the reminder keeps between fires. Times are epoch milliseconds. `ignored` counts shown
 * reminders with no action after them, in a row.
 */
export interface ReminderState {
  readonly lastShownAt: number | null;
  readonly ignored: number;
  readonly lastActedAt: number | null;
}

/** Result of a fire: whether to show a reminder, and the state to keep either way. */
export interface ReminderFire {
  readonly show: boolean;
  readonly state: ReminderState;
}

export const DEFAULT_REMINDER_SETTINGS: ReminderSettings = { on: false, time: "09:00" };
export const DEFAULT_REMINDER_STATE: ReminderState = { lastShownAt: null, ignored: 0, lastActedAt: null };

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** True when value has the ReminderSettings shape and a valid HH:MM time. */
function isReminderSettings(value: unknown): value is ReminderSettings {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.on === "boolean" && typeof v.time === "string" && TIME_PATTERN.test(v.time);
}

/** True when value has the ReminderState shape. */
function isReminderState(value: unknown): value is ReminderState {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v.lastShownAt === null || typeof v.lastShownAt === "number") &&
    typeof v.ignored === "number" &&
    (v.lastActedAt === null || typeof v.lastActedAt === "number")
  );
}

/** Reads the settings from storage. A missing or malformed value counts as off. */
export async function loadReminderSettings(area: StorageArea): Promise<ReminderSettings> {
  const items = await area.get(REMINDER_SETTINGS_KEY);
  const value = items[REMINDER_SETTINGS_KEY];
  return isReminderSettings(value) ? value : DEFAULT_REMINDER_SETTINGS;
}

/** Reads the state from storage. A missing or malformed value counts as nothing shown yet. */
export async function loadReminderState(area: StorageArea): Promise<ReminderState> {
  const items = await area.get(REMINDER_STATE_KEY);
  const value = items[REMINDER_STATE_KEY];
  return isReminderState(value) ? value : DEFAULT_REMINDER_STATE;
}

/** Writes the state to storage. */
export async function saveReminderState(area: StorageArea, state: ReminderState): Promise<void> {
  await area.set({ [REMINDER_STATE_KEY]: state });
}

/** Records an action at now: the reminder is answered, so the ignored count goes back to 0. */
export async function markActed(area: StorageArea, now: number): Promise<void> {
  const state = await loadReminderState(area);
  await saveReminderState(area, { ...state, ignored: 0, lastActedAt: now });
}

/** Days from one shown reminder to the next: 1 below 2 ignored, 2 from 2, 7 from 4. */
export function gapDays(ignored: number): number {
  if (ignored >= 4) return 7;
  if (ignored >= 2) return 2;
  return 1;
}

/** Local midnight of the day that holds ms. */
function startOfLocalDay(ms: number): Date {
  const day = new Date(ms);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate());
}

/** True when a and b fall on the same local calendar day. */
function sameLocalDay(a: number, b: number): boolean {
  return startOfLocalDay(a).getTime() === startOfLocalDay(b).getTime();
}

/** The hours and minutes of a validated "HH:MM" time. */
function clockOf(time: string): { hours: number; minutes: number } {
  const match = TIME_PATTERN.exec(time);
  if (match === null) throw new Error(`reminder time "${time}" is not HH:MM`);
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

/**
 * Epoch ms of the next reminder, or null when reminders are off. It falls on the local day gapDays(ignored)
 * after the last shown reminder (today when none was shown yet), at the settings time. A time already past
 * gives now, so a missed reminder fires at once. A user who acted today is not reminded at once: the
 * reminder waits for the next settings time.
 */
export function nextReminderAt(settings: ReminderSettings, state: ReminderState, now: number): number | null {
  if (!settings.on) return null;
  const { hours, minutes } = clockOf(settings.time);
  const anchor = state.lastShownAt === null ? now : state.lastShownAt;
  const days = state.lastShownAt === null ? 0 : gapDays(state.ignored);
  const anchorDay = new Date(anchor);
  const due = new Date(anchorDay.getFullYear(), anchorDay.getMonth(), anchorDay.getDate() + days, hours, minutes);
  if (due.getTime() >= now) return due.getTime();
  if (state.lastActedAt === null || !sameLocalDay(state.lastActedAt, now)) return now;
  const today = startOfLocalDay(now);
  today.setHours(hours, minutes);
  if (today.getTime() <= now) today.setDate(today.getDate() + 1);
  return today.getTime();
}

/**
 * Decides one fire at now. Nothing is shown when reminders are off or one was already shown on this local day.
 * A shown reminder with no action after it counts as ignored; the count rises by 1 at the next shown reminder.
 */
export function fireReminder(settings: ReminderSettings, state: ReminderState, now: number): ReminderFire {
  if (!settings.on) return { show: false, state };
  if (state.lastShownAt !== null && sameLocalDay(state.lastShownAt, now)) return { show: false, state };
  const unanswered =
    state.lastShownAt !== null && (state.lastActedAt === null || state.lastActedAt < state.lastShownAt);
  return {
    show: true,
    state: {
      lastShownAt: now,
      ignored: unanswered ? state.ignored + 1 : state.ignored,
      lastActedAt: state.lastActedAt,
    },
  };
}
