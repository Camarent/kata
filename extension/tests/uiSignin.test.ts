import { describe, expect, it, vi } from "vitest";
import { renderSignIn, renderSignedOut } from "../src/ui/panel/signin";
import { TEXT_APP_NAME } from "../src/ui/strings";
import type { PanelHandlers } from "../src/types";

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
    onDeleteCourse: vi.fn(async () => {}),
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
    const screen = renderSignIn(handlers({ onSignIn }), { prefill: "", canCancel: false });
    screen.querySelector<WaInput>('wa-input[name="baseUrl"]')!.value = "https://kata.example.org";
    screen.querySelector<HTMLElement>('wa-button[type="submit"]')!.click();
    await vi.waitFor(() => expect(onSignIn).toHaveBeenCalledWith({ baseUrl: "https://kata.example.org" }));
  });

  it("shows the app header with the app name and no connection chip", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: false });
    expect(screen.querySelector(".panel-head .app-name")?.textContent).toBe(TEXT_APP_NAME);
    expect(screen.querySelector(".connind")).toBeNull();
  });

  it("uses the brand variant on Sign in and keeps Cancel neutral", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: true });
    expect(screen.querySelector('wa-button[type="submit"]')?.getAttribute("variant")).toBe("brand");
    const cancel = [...screen.querySelectorAll("wa-button")].find((b) => b.textContent?.trim() === "Cancel");
    expect(cancel?.getAttribute("variant")).toBeNull();
  });

  it("keeps the error paragraph empty when there is no message, so the :empty rule hides it", () => {
    const screen = renderSignIn(handlers(), { prefill: "", canCancel: false });
    expect(screen.querySelector(".error")?.textContent).toBe("");
  });

  it("signed-out screen shows the app header and a brand Sign in button", () => {
    const screen = renderSignedOut({ prefill: "" }, handlers());
    expect(screen.querySelector(".panel-head .app-name")?.textContent).toBe(TEXT_APP_NAME);
    expect(screen.querySelector(".signed-out-sign-in")?.getAttribute("variant")).toBe("brand");
  });
});
