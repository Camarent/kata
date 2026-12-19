import { afterEach, describe, expect, it, vi } from "vitest";
import { mountPreact } from "../src/ui/jsx/mount";
import {
  SettingsNotify,
  TEXT_SETTINGS_NOTIFY,
  type SettingsNotifyProps,
} from "../src/ui/panel/settingsNotify";
import type { StudyProfileOut } from "../src/coreClientStudy";

const PROFILE: StudyProfileOut = {
  daily_cap: 30,
  daily_minutes: 20,
  interval_bias: 1,
  notify: false,
  seconds_per_item: 20,
  target_retention: 0.8,
};

const hosts: HTMLElement[] = [];

function mount(props: SettingsNotifyProps): HTMLElement {
  const host = mountPreact(SettingsNotify, props);
  document.body.append(host);
  hosts.push(host);
  return host;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The switch element of a mounted host; a missing switch fails the test. */
function switchOf(host: HTMLElement): Element {
  const sw = host.querySelector("wa-switch");
  if (sw === null) throw new Error("no wa-switch in the host");
  return sw;
}

function click(host: HTMLElement): void {
  switchOf(host).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

describe("SettingsNotify", () => {
  it("requests permission from the click and saves notify true when granted", async () => {
    const requestNotifications = vi.fn((): Promise<boolean> => Promise.resolve(true));
    const saveProfile = vi.fn((): Promise<StudyProfileOut> => Promise.resolve(PROFILE));
    const host = mount({ profile: PROFILE, requestNotifications, saveProfile });
    expect(requestNotifications).not.toHaveBeenCalled();
    click(host);
    expect(requestNotifications).toHaveBeenCalledTimes(1);
    await flush();
    expect(saveProfile).toHaveBeenCalledWith({ ...PROFILE, notify: true });
    expect(switchOf(host).getAttribute("aria-checked")).toBe("true");
  });

  it("saves nothing and shows the text when denied", async () => {
    const requestNotifications = vi.fn((): Promise<boolean> => Promise.resolve(false));
    const saveProfile = vi.fn((): Promise<StudyProfileOut> => Promise.resolve(PROFILE));
    const host = mount({ profile: PROFILE, requestNotifications, saveProfile });
    click(host);
    await flush();
    expect(saveProfile).not.toHaveBeenCalled();
    expect(host.textContent).toContain(TEXT_SETTINGS_NOTIFY.denied);
    expect(switchOf(host).getAttribute("aria-checked")).toBe("false");
  });

  it("saves notify false when turned off, without a permission request", async () => {
    const requestNotifications = vi.fn((): Promise<boolean> => Promise.resolve(true));
    const saveProfile = vi.fn((): Promise<StudyProfileOut> => Promise.resolve(PROFILE));
    const host = mount({ profile: { ...PROFILE, notify: true }, requestNotifications, saveProfile });
    click(host);
    await flush();
    expect(requestNotifications).not.toHaveBeenCalled();
    expect(saveProfile).toHaveBeenCalledWith({ ...PROFILE, notify: false });
    expect(switchOf(host).getAttribute("aria-checked")).toBe("false");
  });
});
