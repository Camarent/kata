import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { ReminderSettings } from "../../reminder";

/** Texts of the daily-notifications switch and its time input. */
export const TEXT_SETTINGS_NOTIFY = {
  label: "Daily notifications",
  time: "Reminder time",
  heading: "Reminder",
  line: "At most one a day, at the time you choose.",
  denied: "Notifications are blocked. Allow them in the browser to turn this on.",
  failed: "Could not save. Try again.",
} as const;

/** What the switch needs: the stored reminder settings and the two effects it triggers. */
export interface SettingsNotifyProps {
  settings: ReminderSettings;
  /** Asks the browser for notification permission; true when granted. Called inside the click handler. */
  requestNotifications: () => Promise<boolean>;
  /** Saves the reminder settings to storage; rejects when the write fails. */
  saveSettings: (settings: ReminderSettings) => Promise<unknown>;
}

/**
 * Settings switch for the daily reminder, with its time. Turning it on asks for permission first and saves
 * only when granted; turning it off saves without asking. A failed save keeps the last saved state.
 */
export function SettingsNotify({ settings, requestNotifications, saveSettings }: SettingsNotifyProps): JSX.Element {
  const [current, setCurrent] = useState(settings);
  const [message, setMessage] = useState("");

  const save = async (next: ReminderSettings): Promise<void> => {
    try {
      await saveSettings(next);
      setCurrent(next);
      setMessage("");
    } catch {
      setMessage(TEXT_SETTINGS_NOTIFY.failed);
    }
  };

  // The permission request must start in this handler: Chrome needs the user gesture.
  const toggle = (event: MouseEvent): void => {
    // One user click on wa-switch also clicks its inner input: only the host click toggles.
    if (event.target !== event.currentTarget) return;
    event.preventDefault();
    if (current.on) {
      void save({ ...current, on: false });
      return;
    }
    void requestNotifications().then(
      (granted) => {
        if (!granted) {
          setMessage(TEXT_SETTINGS_NOTIFY.denied);
          return undefined;
        }
        return save({ ...current, on: true });
      },
      () => {
        setMessage(TEXT_SETTINGS_NOTIFY.denied);
      },
    );
  };

  const changeTime = (event: Event): void => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.value === "") return;
    void save({ ...current, time: input.value });
  };

  return (
    <section class="settings-section settings-notify">
      <h3>{TEXT_SETTINGS_NOTIFY.heading}</h3>
      <p class="settings-section-line">{TEXT_SETTINGS_NOTIFY.line}</p>
      <wa-switch
        class="settings-notify-switch"
        checked={current.on}
        aria-checked={current.on ? "true" : "false"}
        onClick={toggle}
      >
        <span>{TEXT_SETTINGS_NOTIFY.label}</span>
      </wa-switch>
      <input
        type="time"
        class="settings-notify-time"
        aria-label={TEXT_SETTINGS_NOTIFY.time}
        value={current.time}
        onChange={changeTime}
      />
      {message === "" ? null : <p class="settings-notify-message" role="status">{message}</p>}
    </section>
  );
}
