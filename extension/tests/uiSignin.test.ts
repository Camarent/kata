import { describe, expect, it, onTestFinished, vi } from "vitest";
import { renderSignIn, renderSignedOut } from "../src/ui/panel/signin";
import { TEXT_APP_NAME, TEXT_CONN_DETAIL } from "../src/ui/strings";
import type { PanelHandlers } from "../src/types";
import { fakeDailyApi } from "./helpers/dailyApiFake";
import { fakePathHandlers } from "./helpers/pathHandlersFake";

/** Web Awesome form controls render as custom elements: the value is a property. */
type WaInput = HTMLElement & { value: string };

// jsdom does not load Web Awesome, and a click on an unregistered custom element submits nothing.
// Stand-in for wa-button: a submit click asks the owning form to submit, as the real control does.
if (!customElements.get("wa-button")) {
  customElements.define(
    "wa-button",
    class extends HTMLElement {
      click(): void {
        if (this.getAttribute("type") === "submit") this.closest("form")?.requestSubmit();
      }
    },
  );
}

/** Full panel handler set; the sign-in screen only calls onSignIn and onCancelChange. */
function handlers(overrides: Partial<PanelHandlers> = {}): PanelHandlers {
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
    ...overrides,
  };
}

describe("sign-in form", () => {
  it("calls onSignIn with the typed server URL when the form is submitted", async () => {
    const onSignIn = vi.fn(async () => {});
    const screen = renderSignIn(handlers({ onSignIn }), { prefill: "", canCancel: false, connected: false });
    // The panel attaches the screen before a user can click; a detached form ignores requestSubmit (jsdom 31.3).
    document.body.append(screen);
    onTestFinished(() => screen.remove());
    screen.querySelector<WaInput>('wa-input[name="baseUrl"]')!.value = "https://kata.example.org";
    screen.querySelector<HTMLElement>('wa-button[type="submit"]')!.click();
    await vi.waitFor(() => expect(onSignIn).toHaveBeenCalledWith({ baseUrl: "https://kata.example.org" }));
  });

  it("shows the header with the logo and the app name, and no Server down chip when not connected", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: false, connected: false });
    expect(screen.querySelector(".panel-head .logo svg")).not.toBeNull();
    expect(screen.querySelector(".panel-head .app-name")?.textContent).toBe(TEXT_APP_NAME);
    expect(screen.querySelector(".panel-head .connind")).toBeNull();
  });

  it("shows the Connected chip only when connected is true", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: false, connected: true });
    expect(screen.querySelector(".panel-head .connind")?.textContent).toBe(TEXT_CONN_DETAIL[0]);
  });

  it("shows the server URL placeholder on a first run with no prefilled URL", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: false, connected: false });
    expect(screen.querySelector<HTMLElement>('wa-input[name="baseUrl"]')?.getAttribute("placeholder")).toBe(
      "https://kata.example.org",
    );
  });

  it("has no Code, Device label or other field, only the server URL input", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: false, connected: false });
    expect(screen.textContent).not.toContain("Device label");
    expect(screen.querySelector('input[name="code"], wa-input[name="code"]')).toBeNull();
    expect(screen.querySelectorAll("wa-input")).toHaveLength(1);
  });

  it("uses the brand variant on Sign in and keeps Cancel neutral", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: true, connected: false });
    expect(screen.querySelector('wa-button[type="submit"]')?.getAttribute("variant")).toBe("brand");
    const cancel = [...screen.querySelectorAll("wa-button")].find((b) => b.textContent?.trim() === "Cancel");
    expect(cancel?.getAttribute("variant")).toBeNull();
  });

  it("keeps the error paragraph empty when there is no message, so the :empty rule hides it", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: false, connected: false });
    expect(screen.querySelector(".error")?.textContent).toBe("");
  });

  it("signed-out screen shows the app header and a brand Sign in button", () => {
    const screen = renderSignedOut({ prefill: "" }, handlers());
    expect(screen.querySelector(".panel-head .app-name")?.textContent).toBe(TEXT_APP_NAME);
    expect(screen.querySelector(".signed-out-sign-in")?.getAttribute("variant")).toBe("brand");
  });
});

describe("sign-in help", () => {
  it("links to the deployment help in a new tab, and draws no Code field", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: false, connected: false });
    const help = screen.querySelector<HTMLAnchorElement>("a.signin-help");
    expect(help?.getAttribute("href")).toBe("https://github.com/Camarent/kata/blob/master/docs/deployment.md");
    expect(help?.getAttribute("target")).toBe("_blank");
    expect(screen.querySelectorAll("form.signin wa-input")).toHaveLength(1);
    expect(screen.querySelector('[name="code"]')).toBeNull();
  });
});
