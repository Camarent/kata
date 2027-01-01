import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSettingsView } from "../src/sidepanelSettingsView";
import type { PanelState } from "../src/sidepanelState";
import type { PanelHandlers } from "../src/types";
import { TEXT_SETTINGS_NOTIFY } from "../src/ui/panel/settingsNotify";
import type { ReminderSettings } from "../src/reminder";

const OFF: ReminderSettings = { on: false, time: "09:00" };
const ON: ReminderSettings = { on: true, time: "07:30" };

const hosts: HTMLElement[] = [];

/** A settings-home state: the session is null so the transcript link is not drawn. */
function homeState(reminder?: ReminderSettings): PanelState {
  return {
    settingsPage: null,
    session: null,
    status: { kind: "idle" },
    ...(reminder === undefined ? {} : { reminder }),
  } as unknown as PanelState;
}

/**
 * Draws the settings view into the page and keeps it for the test cleanup. The view reads only the reminder
 * handlers here, so the other PanelHandlers members are left unset.
 */
function render(state: PanelState, handlers: Partial<PanelHandlers>): HTMLElement {
  const host = renderSettingsView(state, handlers as PanelHandlers);
  document.body.append(host);
  hosts.push(host);
  return host;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** The switch element of a drawn view; a missing switch fails the test. */
function switchOf(host: HTMLElement): Element {
  const sw = host.querySelector("wa-switch");
  if (sw === null) throw new Error("no wa-switch in the view");
  return sw;
}

/** The time input of a drawn view; a missing input fails the test. */
function timeOf(host: HTMLElement): HTMLInputElement {
  const input = host.querySelector("input.settings-notify-time");
  if (!(input instanceof HTMLInputElement)) throw new Error("no reminder time input in the view");
  return input;
}

function click(host: HTMLElement): void {
  switchOf(host).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

function changeTime(host: HTMLElement, time: string): void {
  const input = timeOf(host);
  input.value = time;
  // The panel's Preact build binds onChange to the input event, which a browser also fires when a time is picked.
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
});

describe("daily reminder switch on the settings home", () => {
  it("is drawn off at 09:00 when no reminder settings are stored", () => {
    const host = render(homeState(), {
      reminder: { requestNotifications: vi.fn(() => Promise.resolve(true)), save: vi.fn(() => Promise.resolve()) },
    });
    expect(switchOf(host).getAttribute("aria-checked")).toBe("false");
    expect(timeOf(host).value).toBe("09:00");
  });

  it("is drawn from the stored reminder settings", () => {
    const host = render(homeState(ON), {
      reminder: { requestNotifications: vi.fn(() => Promise.resolve(true)), save: vi.fn(() => Promise.resolve()) },
    });
    expect(switchOf(host).getAttribute("aria-checked")).toBe("true");
    expect(timeOf(host).value).toBe("07:30");
  });

  it("is not drawn when the panel wires no reminder handlers", () => {
    const host = render(homeState(), {});
    expect(host.querySelector("wa-switch")).toBeNull();
  });
});

describe("turning the daily reminder on", () => {
  it("asks for notifications only from the click, then saves on when granted", async () => {
    const requestNotifications = vi.fn((): Promise<boolean> => Promise.resolve(true));
    const save = vi.fn((): Promise<void> => Promise.resolve());
    const host = render(homeState(), { reminder: { requestNotifications, save } });
    expect(requestNotifications).not.toHaveBeenCalled();
    click(host);
    expect(requestNotifications).toHaveBeenCalledTimes(1);
    await flush();
    expect(save).toHaveBeenCalledWith({ on: true, time: "09:00" });
    expect(switchOf(host).getAttribute("aria-checked")).toBe("true");
  });

  it("saves nothing and shows the denied text when the permission is refused", async () => {
    const save = vi.fn((): Promise<void> => Promise.resolve());
    const host = render(homeState(), {
      reminder: { requestNotifications: () => Promise.resolve(false), save },
    });
    click(host);
    await flush();
    expect(save).not.toHaveBeenCalled();
    expect(host.textContent).toContain(TEXT_SETTINGS_NOTIFY.denied);
    expect(switchOf(host).getAttribute("aria-checked")).toBe("false");
  });

  it("leaves it off with the denied text when the permission request is unsupported", async () => {
    const save = vi.fn((): Promise<void> => Promise.resolve());
    const host = render(homeState(), {
      reminder: { requestNotifications: () => Promise.reject(new Error("unsupported")), save },
    });
    click(host);
    await flush();
    expect(save).not.toHaveBeenCalled();
    expect(host.textContent).toContain(TEXT_SETTINGS_NOTIFY.denied);
    expect(switchOf(host).getAttribute("aria-checked")).toBe("false");
  });
});

describe("the reminder time", () => {
  it("saves the chosen time and keeps the switch state", async () => {
    const save = vi.fn((): Promise<void> => Promise.resolve());
    const host = render(homeState(ON), { reminder: { requestNotifications: vi.fn(), save } });
    changeTime(host, "18:45");
    await flush();
    expect(save).toHaveBeenCalledWith({ on: true, time: "18:45" });
    expect(timeOf(host).value).toBe("18:45");
  });
});

describe("turning the daily reminder off", () => {
  it("saves off without any permission request", async () => {
    const requestNotifications = vi.fn((): Promise<boolean> => Promise.resolve(true));
    const save = vi.fn((): Promise<void> => Promise.resolve());
    const host = render(homeState(ON), { reminder: { requestNotifications, save } });
    click(host);
    await flush();
    expect(requestNotifications).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith({ on: false, time: "07:30" });
    expect(switchOf(host).getAttribute("aria-checked")).toBe("false");
  });
});

describe("a failed save", () => {
  it("shows the failed text and keeps the switch off when turning on", async () => {
    const host = render(homeState(), {
      reminder: {
        requestNotifications: () => Promise.resolve(true),
        save: () => Promise.reject(new Error("storage full")),
      },
    });
    click(host);
    await flush();
    expect(host.textContent).toContain(TEXT_SETTINGS_NOTIFY.failed);
    expect(switchOf(host).getAttribute("aria-checked")).toBe("false");
  });

  it("shows the failed text and keeps the switch on when turning off", async () => {
    const host = render(homeState(ON), {
      reminder: {
        requestNotifications: () => Promise.resolve(true),
        save: () => Promise.reject(new Error("storage full")),
      },
    });
    click(host);
    await flush();
    expect(host.textContent).toContain(TEXT_SETTINGS_NOTIFY.failed);
    expect(switchOf(host).getAttribute("aria-checked")).toBe("true");
  });

  it("has a Reminder heading and a short line above the switch", () => {
    const host = render(homeState(OFF), {
      reminder: { requestNotifications: vi.fn(() => Promise.resolve(true)), save: vi.fn(() => Promise.resolve()) },
    });
    const heading = host.querySelector("section.settings-notify h3");
    const line = host.querySelector("section.settings-notify p.settings-section-line");
    expect(heading?.textContent).toBe(TEXT_SETTINGS_NOTIFY.heading);
    expect(line?.textContent).toBe(TEXT_SETTINGS_NOTIFY.line);
  });
});
