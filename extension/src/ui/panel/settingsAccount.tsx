import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import {
  TEXT_SETTINGS_CONNECTION,
  TEXT_SIGNOUT_CONFIRM,
  SIGNOUT_UNSYNCED_ONE,
  INLINE_PENDING_COPY,
} from "../strings";
import { BackButton } from "./settingsPages";

const [
  C_TITLE,
  SERVER_URL,
  DEVICE_LABEL,
  CONNECTED,
  SERVER_DOWN,
  SIGN_OUT,
  C_BACK,
] = TEXT_SETTINGS_CONNECTION;
const [SO_TITLE, SO_UNSYNCED, SO_CONFIRM, SO_CANCEL, SO_FAILED] =
  TEXT_SIGNOUT_CONFIRM;

/** Props of the connection page: the server, the device label and whether the server answers. */
interface SettingsConnectionProps {
  baseUrl: string;
  deviceLabel: string;
  serverUp: boolean;
}

type SettingsConnectionHandlers = {
  onSignOut: () => void;
  onChangeServer: () => void;
  onDisconnect: () => void | Promise<void>;
  onBack?: () => void;
};

/** Connection settings body: server URL, device label, Connected or Server down, Change server, Disconnect, Sign out and Back. */
function SettingsConnectionView({
  props,
  handlers,
}: {
  props: SettingsConnectionProps;
  handlers: SettingsConnectionHandlers;
}): JSX.Element {
  return (
    <section class="settings-connection">
      <h2>{C_TITLE}</h2>
      <p class="origin">{`${SERVER_URL}: ${props.baseUrl}`}</p>
      <p class="device">{`${DEVICE_LABEL}: ${props.deviceLabel}`}</p>
      <p class="conn-state">{props.serverUp ? CONNECTED : SERVER_DOWN}</p>
      <wa-button
        type="button"
        class="btn change-server"
        onClick={() => handlers.onChangeServer()}
      >
        {INLINE_PENDING_COPY.changeServer}
      </wa-button>
      <wa-button
        type="button"
        class="btn disconnect danger"
        variant="danger"
        appearance="outlined"
        onClick={() => void handlers.onDisconnect()}
      >
        {INLINE_PENDING_COPY.disconnect}
      </wa-button>
      <wa-button
        type="button"
        class="btn sign-out danger"
        variant="danger"
        appearance="outlined"
        onClick={() => handlers.onSignOut()}
      >
        {SIGN_OUT}
      </wa-button>
      <BackButton label={C_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Connection settings: server URL, device label, Connected or Server down, Sign out and Back. */
export function renderSettingsConnection(
  props: SettingsConnectionProps,
  handlers: SettingsConnectionHandlers,
): HTMLElement {
  return mountPreact(SettingsConnectionView, { props, handlers });
}

/** Props of the sign-out confirm: marks not yet synced, and whether the last sign-out failed. */
interface SignOutConfirmProps {
  unsynced: number;
  failed: boolean;
}

type SignOutConfirmHandlers = {
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
};

/** Sign-out confirm body: the title, the unsynced note and failure line, then Confirm and Cancel. */
function SignOutConfirmView({
  props,
  handlers,
}: {
  props: SignOutConfirmProps;
  handlers: SignOutConfirmHandlers;
}): JSX.Element {
  const confirm = async (): Promise<void> => {
    try {
      await handlers.onConfirm();
    } catch {
      // The caller owns the failure message (failed: true on its next render).
    }
  };
  return (
    <section class="signout-confirm">
      <h2>{SO_TITLE}</h2>
      {/* Contract: exactly one mark uses SIGNOUT_UNSYNCED_ONE (singular); any other count uses the plural SO_UNSYNCED with the live count. */}
      {props.unsynced > 0 && (
        <p class="note">
          {props.unsynced === 1
            ? SIGNOUT_UNSYNCED_ONE
            : SO_UNSYNCED.replace(/^\d+/, String(props.unsynced))}
        </p>
      )}
      {props.failed && <p class="error">{SO_FAILED}</p>}
      <wa-button
        type="button"
        class="btn confirm-sign-out danger"
        variant="danger"
        appearance="outlined"
        onClick={() => void confirm()}
      >
        {SO_CONFIRM}
      </wa-button>
      <wa-button
        type="button"
        class="btn cancel-sign-out"
        onClick={() => handlers.onCancel()}
      >
        {SO_CANCEL}
      </wa-button>
    </section>
  );
}

/**
 * Sign-out confirm. The unsynced note appears only when marks wait; its count follows the number of
 * unsynced marks. "Could not sign out." appears after a failed attempt. A rejected `onConfirm` is caught
 * here so no unhandled rejection is raised; the caller shows the failure by re-rendering with `failed: true`.
 */
export function renderSignOutConfirm(
  props: SignOutConfirmProps,
  handlers: SignOutConfirmHandlers,
): HTMLElement {
  return mountPreact(SignOutConfirmView, { props, handlers });
}
