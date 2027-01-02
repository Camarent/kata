import { render } from "preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_CSS } from "../src/ui/panel/settingsCss";
import { renderSettingsAppearance } from "../src/ui/panel/settingsPages";
import { renderSettingsConnection, renderSignOutConfirm } from "../src/ui/panel/settingsAccount";
import { renderSignIn, renderSignedOut } from "../src/ui/panel/signin";
import type { PanelHandlers } from "../src/types";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { fakePathHandlers } from "./helpers/pathHandlersFake";

const hosts: HTMLElement[] = [];

function mountedIn(node: HTMLElement): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  hosts.push(host);
  host.append(node);
  return host;
}

function connectionScreen(): HTMLElement {
  return mountedIn(
    renderSettingsConnection(
      { baseUrl: "https://kata.example.org", deviceLabel: "laptop", serverUp: true },
      { onSignOut: vi.fn(), onChangeServer: vi.fn(), onDisconnect: vi.fn(), onBack: vi.fn() },
    ),
  );
}

/** Panel handlers the sign-in screens never call; only the shape matters here. */
function signInHandlers(): PanelHandlers {
  return {
    onTab: vi.fn(),
    dailyApi: fakeDailyApi(),
    onSignIn: vi.fn(),
    onDisconnect: vi.fn(),
    onChangeServer: vi.fn(),
    onCancelChange: vi.fn(),
    onKnown: vi.fn(async () => "saved" as const),
    onScan: vi.fn(async () => {}),
    onReview: vi.fn(async () => {}),
    onSetConcept: vi.fn(async () => {}),
    onCloseReview: vi.fn(),
    onOpenCourse: vi.fn(async () => {}),
    onOpenCoursePreview: vi.fn(async () => {}),
    onDeleteCourse: vi.fn(async () => {}),
    ...fakePathHandlers(),
    onCreateCourse: vi.fn(async () => {}),
    onRegenerateCourse: vi.fn(async () => {}),
    onModelhost: vi.fn(async () => ({ ok: true, text: "done" })),
    onRetry: vi.fn(async () => {}),
    onShowQueue: vi.fn(),
    onCloseQueue: vi.fn(),
  };
}

afterEach(() => {
  for (const host of hosts.splice(0)) host.remove();
  document.body.replaceChildren();
});

describe("destructive buttons carry the danger class", () => {
  it("gives Disconnect and Sign out the danger class and leaves Change server neutral", () => {
    const screen = connectionScreen();
    expect(screen.querySelector(".disconnect")?.classList.contains("danger")).toBe(true);
    expect(screen.querySelector(".sign-out")?.classList.contains("danger")).toBe(true);
    expect(screen.querySelector(".change-server")?.classList.contains("danger")).toBe(false);
  });

  it("gives the sign-out confirm button the danger class", () => {
    const screen = mountedIn(
      renderSignOutConfirm({ unsynced: 0, failed: false }, { onConfirm: vi.fn(), onCancel: vi.fn() }),
    );
    expect(screen.querySelector(".confirm-sign-out")?.classList.contains("danger")).toBe(true);
    expect(screen.querySelector(".cancel-sign-out")?.classList.contains("danger")).toBe(false);
  });
});

describe("sign-in screens draw no Server down chip", () => {
  it("renderSignIn with connected false has no connind element", () => {
    const screen = renderSignIn(signInHandlers(), { prefill: "", canCancel: false, connected: false });
    expect(screen.querySelector(".connind")).toBeNull();
  });

  it("renderSignedOut has no connind element", () => {
    const screen = renderSignedOut({ prefill: "" }, signInHandlers());
    expect(screen.querySelector(".connind")).toBeNull();
  });
});

describe("settings style rules", () => {
  it("has a .danger rule that uses a token colour and no hex", () => {
    expect(SETTINGS_CSS).toMatch(/\.btn\.danger[^{]*\{[^}]*var\(--color-/);
    expect(SETTINGS_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("keeps the appearance Back button neutral, without the primary class", () => {
    const screen = mountedIn(renderSettingsAppearance({ theme: "system" }, { onTheme: vi.fn(), onBack: vi.fn() }));
    const back = screen.querySelector(".back");
    expect(back).not.toBeNull();
    expect(back?.classList.contains("primary")).toBe(false);
  });
});
