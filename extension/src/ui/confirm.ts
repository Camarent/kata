import { h, type JSX } from "preact";
import { el } from "./dom";
import { mountPreact } from "./jsx/mount";
import { INLINE_PENDING_COPY } from "./strings";

export interface ConfirmOptions {
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
}

interface ConfirmBoxProps {
  readonly message: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly onDone: (ok: boolean) => void;
}

/** Web Awesome dialog holding the message and the wa-button confirm and cancel. Closing it cancels. */
function ConfirmBox(props: ConfirmBoxProps): JSX.Element {
  return h(
    "wa-dialog",
    {
      open: true,
      "without-header": true,
      ref: (node: HTMLElement | null) => node?.addEventListener("wa-hide", () => props.onDone(false)),
    },
    h("span", { class: "confirm-message" }, props.message),
    h("wa-button", { class: "confirm-yes", type: "button", onClick: () => props.onDone(true) }, props.confirmLabel),
    h("wa-button", { class: "confirm-no", type: "button", onClick: () => props.onDone(false) }, props.cancelLabel),
  );
}

/**
 * Panel confirm inside host: a Web Awesome dialog with wa-button confirm and cancel. Resolves true
 * on confirm and false on cancel, then removes its box from host. Only the side panel registers
 * Web Awesome; page overlay callers use askOverlayConfirm.
 */
export function askConfirm(host: HTMLElement, options: ConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const box = mountPreact(ConfirmBox, {
      message: options.message,
      confirmLabel: options.confirmLabel,
      cancelLabel: options.cancelLabel ?? INLINE_PENDING_COPY.cancel,
      onDone: (ok: boolean): void => {
        if (settled) return;
        settled = true;
        box.remove();
        resolve(ok);
      },
    });
    box.className = "confirm";
    host.append(box);
  });
}

/**
 * Overlay confirm inside host, plain DOM for page content scripts where wa-* tags are unknown
 * elements: the message, a confirm button and a cancel button. Resolves true on confirm and false
 * on cancel, then removes its box from host.
 */
export function askOverlayConfirm(host: HTMLElement, options: ConfirmOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const box = el("div", undefined, "confirm");
    const message = el("span", options.message, "confirm-message");
    const confirm = el("button", options.confirmLabel, "confirm-yes");
    confirm.type = "button";
    const cancel = el("button", options.cancelLabel ?? INLINE_PENDING_COPY.cancel, "confirm-no");
    cancel.type = "button";
    const done = (ok: boolean): void => {
      box.remove();
      resolve(ok);
    };
    confirm.addEventListener("click", () => done(true));
    cancel.addEventListener("click", () => done(false));
    box.append(message, confirm, cancel);
    host.append(box);
  });
}
