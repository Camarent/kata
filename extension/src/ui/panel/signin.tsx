import type { JSX } from "preact";
import { useCallback, useRef, useState } from "preact/hooks";
import { CoreAuthError } from "../../coreClientErrors";
import { OidcSettingsError } from "../../oidcSettings";
import type { PanelHandlers } from "../../types";
import { MascotIcon } from "../card/mascot";
import { mountPreact } from "../jsx/mount";
import type { WaInput } from "../jsx/webAwesomeTags";
import { TEXT_APP_NAME, TEXT_CONN_DETAIL, TEXT_SIGNED_OUT, TEXT_SIGNIN } from "../strings";
import { isOfflineError, isTimeoutError, userMessage } from "../userMessage";

const [HEADING, SERVER_LABEL, SUBMIT, SIGNING_IN, FAILED] = TEXT_SIGNIN;
const [SIGNED_OUT, SIGN_IN_BUTTON, NEEDS_DEVICE] = TEXT_SIGNED_OUT;
const [CONNECTED] = TEXT_CONN_DETAIL;
/** Deployment help: where the sign-in server address comes from (docs/deployment.md). */
const SIGNIN_HELP_URL = "https://github.com/Camarent/kata/blob/master/docs/deployment.md";
const SIGNIN_HELP_LABEL = "Where do I find the server address?";

/**
 * Form copy for a rejected sign-in: the failure-table copy when the core is offline, times out or
 * rejects the credentials, the OIDC settings error text, else "Could not sign in".
 * The raw error text is never shown.
 */
export function signInFailureText(err: unknown): string {
  if (err instanceof OidcSettingsError) return err.message;
  // isOfflineError matches the message, not only the name: Chrome may drop the name of an error passed through sendMessage.
  if (isOfflineError(err) || isTimeoutError(err)) return userMessage(err);
  if (err instanceof CoreAuthError || (err instanceof Error && err.name === "AuthError")) return userMessage(err);
  return FAILED;
}

/**
 * Props of the sign-in screen: the URL to prefill, whether Cancel shows (change server), and whether the
 * server is connected (a session exists and the link answers). The chip reads it; it is never fixed.
 */
interface SignInScreenProps {
  prefill: string;
  canCancel: boolean;
  connected: boolean;
}

/** Props of the signed-out screen: the URL the sign-in form opens with. */
interface SignedOutScreenProps {
  prefill: string;
}

/**
 * Host kept from the previous draw of the same sign-in screen. The screen renders into it, so the
 * form keeps its typed URL, error text and busy state across panel redraws. Omitted: a new host.
 */
export interface ScreenHostProps {
  host?: HTMLElement | undefined;
}

type SignInFormProps = SignInScreenProps & { handlers: PanelHandlers };

/**
 * App header of the sign-in screens: the logo, the app name and, only when connected is true, the
 * Connected chip. The sign-in screens draw no Server down chip: they show no connection state.
 */
function AppHeader({ connected }: { connected: boolean }): JSX.Element {
  return (
    <div class="panel-head">
      <span class="logo">
        <MascotIcon />
      </span>
      <span class="app-name">{TEXT_APP_NAME}</span>
      {connected && <span class="connind">{CONNECTED}</span>}
    </div>
  );
}

/**
 * Sign-in form: the server URL only. While onSignIn runs the form shows
 * "Signing in..." and the submit is disabled. A rejected sign-in shows the failure text from signInFailureText.
 */
function SignInForm({ prefill, canCancel, connected, handlers }: SignInFormProps): JSX.Element {
  const [message, setMessage] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const server = useRef<WaInput | null>(null);
  // The prefill is taken once, on the first draw of this form: a later prefill (a new pendingUrl) must not overwrite the typed URL.
  const [initialUrl] = useState(prefill);
  const setServer = useCallback(
    (node: WaInput | null) => {
      server.current = node;
      if (node !== null) node.value = initialUrl;
    },
    [initialUrl],
  );

  const submit = async (event: Event): Promise<void> => {
    event.preventDefault();
    const baseUrl = (server.current?.value ?? "").trim();
    if (baseUrl === "") {
      setMessage("Enter the server URL");
      return;
    }
    setMessage(SIGNING_IN);
    setSigningIn(true);
    try {
      // onSignIn reports the refused permission and bad URL through the notice; a rejected sign-in comes here.
      await handlers.onSignIn({ baseUrl });
      setMessage("");
    } catch (err) {
      setMessage(signInFailureText(err));
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div class="signin-screen">
      <AppHeader connected={connected} />
      <form class="signin" onSubmit={(event) => void submit(event)}>
        <h2>{HEADING}</h2>
        <label>
          {SERVER_LABEL}
          <wa-input ref={setServer} name="baseUrl" type="text" placeholder="https://kata.example.org" />
        </label>
        <wa-button type="submit" variant="brand" disabled={signingIn}>
          {SUBMIT}
        </wa-button>
        {canCancel && (
          <wa-button type="button" onClick={() => handlers.onCancelChange()}>
            Cancel
          </wa-button>
        )}
        <p class="error" role="alert">
          {message}
        </p>
      </form>
      {/* Outside the form: Tab leaves the form after its fields and button, the help link is not a field. */}
      <a class="signin-help" href={SIGNIN_HELP_URL} target="_blank" rel="noopener noreferrer">
        {SIGNIN_HELP_LABEL}
      </a>
    </div>
  );
}

/**
 * Signed-out screen: the notice and the Sign in button. The button swaps this block for the
 * sign-in form in place, with the same prefilled URL.
 */
function SignedOut({ prefill, handlers }: SignedOutScreenProps & { handlers: PanelHandlers }): JSX.Element {
  const [signingIn, setSigningIn] = useState(false);
  // The signed-out screen only shows with no session, so the chip is never Connected here.
  if (signingIn) return <SignInForm prefill={prefill} canCancel={false} connected={false} handlers={handlers} />;
  return (
    <div class="signed-out-screen">
      <AppHeader connected={false} />
      <div class="signed-out">
        <p class="signed-out-text">{SIGNED_OUT}</p>
        <wa-button type="button" variant="brand" class="signed-out-sign-in" onClick={() => setSigningIn(true)}>
          {SIGN_IN_BUTTON}
        </wa-button>
        <p class="signed-out-note">{NEEDS_DEVICE}</p>
      </div>
    </div>
  );
}

/**
 * Sign-in form: the server URL only. While onSignIn runs the form shows
 * "Signing in..." and the submit is disabled. A rejected sign-in shows the failure-table copy when
 * the core is offline or times out, the settings error text when the core's OIDC settings are
 * missing or unsafe, else the could-not-sign-in text.
 */
export function renderSignIn(handlers: PanelHandlers, props: SignInScreenProps & ScreenHostProps): HTMLElement {
  return mountPreact(
    SignInForm,
    { prefill: props.prefill, canCancel: props.canCancel, connected: props.connected, handlers },
    props.host,
  );
}

/**
 * Signed-out screen: the notice and the Sign in button. The button swaps this block for the
 * sign-in form in place, with the same prefilled URL.
 */
export function renderSignedOut(props: SignedOutScreenProps & ScreenHostProps, handlers: PanelHandlers): HTMLElement {
  return mountPreact(SignedOut, { prefill: props.prefill, handlers }, props.host);
}
