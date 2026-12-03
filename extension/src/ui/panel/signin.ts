import { OidcSettingsError } from "../../oidcSettings";
import type { PanelHandlers } from "../../types";
import { el } from "../dom";
import { TEXT_SIGNED_OUT, TEXT_SIGNIN } from "../strings";

const [HEADING, SERVER_LABEL, SUBMIT, SIGNING_IN, FAILED, UNREACHABLE] = TEXT_SIGNIN;
const [SIGNED_OUT, SIGN_IN_BUTTON, NEEDS_DEVICE] = TEXT_SIGNED_OUT;

/**
 * Form copy for a rejected sign-in: "Server not reachable." when the core is offline or times out,
 * the OIDC settings error text, else "Could not sign in". The raw error text is never shown.
 */
export function signInFailureText(err: unknown): string {
  if (err instanceof OidcSettingsError) return err.message;
  if (err instanceof TypeError) return UNREACHABLE;
  // Match the message, not only the name: Chrome may drop the name of an error passed through sendMessage.
  if (err instanceof Error && (/failed to fetch|core is unreachable/i.test(err.message) || err.name === "TimeoutError" || err.name === "AbortError")) {
    return UNREACHABLE;
  }
  return FAILED;
}

/** Props of the sign-in screen: the URL to prefill and whether Cancel shows (change server). */
export interface SignInScreenProps {
  prefill: string;
  canCancel: boolean;
}

/** Props of the signed-out screen: the URL the sign-in form opens with. */
export interface SignedOutScreenProps {
  prefill: string;
}

/**
 * Sign-in form: the server URL only. While onSignIn runs the form shows
 * "Signing in..." and the submit is disabled. A rejected sign-in shows "Server not reachable." when
 * the core is offline or times out, the settings error text when the core's OIDC settings are
 * missing or unsafe, else the could-not-sign-in text.
 */
export function renderSignIn(handlers: PanelHandlers, props: SignInScreenProps): HTMLElement {
  const form = el("form", undefined, "signin");
  form.append(el("h2", HEADING));
  const serverLabel = el("label", SERVER_LABEL);
  const server = el("input");
  server.name = "baseUrl";
  server.type = "text";
  server.placeholder = "https://kata.example.org";
  server.value = props.prefill;
  serverLabel.append(server);
  const submit = el("button", SUBMIT, "btn");
  submit.type = "submit";
  const error = el("p", undefined, "error");
  error.setAttribute("role", "alert");
  form.append(serverLabel, submit);
  if (props.canCancel) {
    const cancel = el("button", "Cancel", "btn");
    cancel.type = "button";
    cancel.addEventListener("click", () => handlers.onCancelChange());
    form.append(cancel);
  }
  form.append(error);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = { baseUrl: server.value.trim() };
    if (input.baseUrl === "") {
      error.textContent = "Enter the server URL";
      return;
    }
    error.textContent = SIGNING_IN;
    submit.disabled = true;
    try {
      // onSignIn reports the refused permission and bad URL through the notice; a rejected sign-in comes here.
      await handlers.onSignIn(input);
      error.textContent = "";
    } catch (err) {
      error.textContent = signInFailureText(err);
    } finally {
      submit.disabled = false;
    }
  });
  return form;
}

/**
 * Signed-out screen: the notice and the Sign in button. The button swaps this block for the
 * sign-in form in place, with the same prefilled URL.
 */
export function renderSignedOut(props: SignedOutScreenProps, handlers: PanelHandlers): HTMLElement {
  const box = el("div", undefined, "signed-out");
  box.append(el("p", SIGNED_OUT, "signed-out-text"));
  const signIn = el("button", SIGN_IN_BUTTON, "btn signed-out-sign-in");
  signIn.type = "button";
  signIn.addEventListener("click", () => box.replaceWith(renderSignIn(handlers, { prefill: props.prefill, canCancel: false })));
  box.append(signIn, el("p", NEEDS_DEVICE, "signed-out-note"));
  return box;
}
