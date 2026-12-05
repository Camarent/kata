import { describe, expect, it, vi } from "vitest";
import { renderSignIn } from "../src/ui/panel/signin";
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
});
