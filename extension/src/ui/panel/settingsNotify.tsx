import type { JSX } from "preact";
import { useState } from "preact/hooks";
import type { StudyProfileOut } from "../../coreClientStudy";

/** Texts of the daily-notifications switch. */
export const TEXT_SETTINGS_NOTIFY = {
  label: "Daily notifications",
  denied: "Notifications are blocked. Allow them in the browser to turn this on.",
  failed: "Could not save. Try again.",
} as const;

/** What the switch needs: the stored profile and the two effects it triggers. */
export interface SettingsNotifyProps {
  profile: StudyProfileOut;
  /** Asks the browser for notification permission; true when granted. Called inside the click handler. */
  requestNotifications: () => Promise<boolean>;
  /** Saves the whole profile through the study profile client method. */
  saveProfile: (profile: StudyProfileOut) => Promise<unknown>;
}

/** Settings switch for daily notifications. Turning it on asks for permission first and saves only when granted. */
export function SettingsNotify({ profile, requestNotifications, saveProfile }: SettingsNotifyProps): JSX.Element {
  const [on, setOn] = useState(profile.notify === true);
  const [message, setMessage] = useState("");

  const save = async (notify: boolean): Promise<void> => {
    try {
      await saveProfile({ ...profile, notify });
      setOn(notify);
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
    if (on) {
      void save(false);
      return;
    }
    const granted = requestNotifications();
    void granted.then(
      (ok) => {
        if (!ok) {
          setOn(false);
          setMessage(TEXT_SETTINGS_NOTIFY.denied);
          return undefined;
        }
        return save(true);
      },
      () => {
        setOn(false);
        setMessage(TEXT_SETTINGS_NOTIFY.denied);
      },
    );
  };

  return (
    <section class="settings-section settings-notify">
      <wa-switch
        class="settings-notify-switch"
        checked={on}
        aria-checked={on ? "true" : "false"}
        onClick={toggle}
      >
        <span>{TEXT_SETTINGS_NOTIFY.label}</span>
      </wa-switch>
      {message === "" ? null : <p class="settings-notify-message" role="status">{message}</p>}
    </section>
  );
}
