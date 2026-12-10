import type { JSX } from "preact";
import { useRef } from "preact/hooks";
import { mountPreact, type WaControl } from "../jsx/mount";
import type { WaInput } from "../jsx/webAwesomeTags";
import {
  TEXT_SETTINGS_ALLOWLIST,
  TEXT_SETTINGS_APPEARANCE,
  TEXT_SETTINGS_CONNECTION,
  TEXT_JOKE_INTERVAL_UNIT,
  TEXT_SETTINGS_JOKES,
  TEXT_SETTINGS_SITES,
  SETTINGS_DOMAIN_FIELD_NAME,
  TEXT_SIGNOUT_CONFIRM,
  INLINE_PENDING_COPY,
} from "../strings";

const [C_TITLE, SERVER_URL, DEVICE_LABEL, CONNECTED, SERVER_DOWN, SIGN_OUT, C_BACK] = TEXT_SETTINGS_CONNECTION;
const [SO_TITLE, SO_UNSYNCED, SO_CONFIRM, SO_CANCEL, SO_FAILED] = TEXT_SIGNOUT_CONFIRM;
const [S_TITLE, S_NOTE, S_REMOVE, S_BACK, S_EMPTY, S_ADD] = TEXT_SETTINGS_SITES;
// The pinned "2 hours" entry is the default label only; the page shows the stored interval with this unit.
const [J_TITLE, J_SHOW, J_ONCE, , J_SOURCE, J_NOTE, J_BACK] = TEXT_SETTINGS_JOKES;
const [A_TITLE, A_THEME, A_LIGHT, A_DARK, A_SYSTEM, A_BACK] = TEXT_SETTINGS_APPEARANCE;
const [L_TITLE, TIER1, TIER2, GENERAL_NOTE, ADD_DOMAIN, START_NOTE, MAKE_TIER1, L_REMOVE, FREE_NOTE, L_BACK] =
  TEXT_SETTINGS_ALLOWLIST;

/** Back button, shown only when the caller gives a handler. */
function BackButton({ label, onBack }: { label: string; onBack: (() => void) | undefined }): JSX.Element | null {
  if (onBack === undefined) return null;
  return (
    <wa-button type="button" class="btn back" onClick={() => onBack()}>
      {label}
    </wa-button>
  );
}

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
      <wa-button type="button" class="btn change-server" onClick={() => handlers.onChangeServer()}>
        {INLINE_PENDING_COPY.changeServer}
      </wa-button>
      <wa-button type="button" class="btn disconnect" onClick={() => void handlers.onDisconnect()}>
        {INLINE_PENDING_COPY.disconnect}
      </wa-button>
      <wa-button type="button" class="btn sign-out" onClick={() => handlers.onSignOut()}>
        {SIGN_OUT}
      </wa-button>
      <BackButton label={C_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Connection settings: server URL, device label, Connected or Server down, Sign out and Back. */
export function renderSettingsConnection(props: SettingsConnectionProps, handlers: SettingsConnectionHandlers): HTMLElement {
  return mountPreact(SettingsConnectionView, { props, handlers });
}

/** Props of the sign-out confirm: marks not yet synced, and whether the last sign-out failed. */
interface SignOutConfirmProps {
  unsynced: number;
  failed: boolean;
}

type SignOutConfirmHandlers = { onConfirm: () => void | Promise<void>; onCancel: () => void };

/** Sign-out confirm body: the title, the unsynced note and failure line, then Confirm and Cancel. */
function SignOutConfirmView({ props, handlers }: { props: SignOutConfirmProps; handlers: SignOutConfirmHandlers }): JSX.Element {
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
      {/* The string names "3 marks are not synced."; the count is live (no singular copy is approved). */}
      {props.unsynced > 0 && <p class="note">{SO_UNSYNCED.replace(/^\d+/, String(props.unsynced))}</p>}
      {props.failed && <p class="error">{SO_FAILED}</p>}
      <wa-button type="button" class="btn confirm-sign-out" onClick={() => void confirm()}>
        {SO_CONFIRM}
      </wa-button>
      <wa-button type="button" class="btn cancel-sign-out" onClick={() => handlers.onCancel()}>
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
export function renderSignOutConfirm(props: SignOutConfirmProps, handlers: SignOutConfirmHandlers): HTMLElement {
  return mountPreact(SignOutConfirmView, { props, handlers });
}

type SitesHandlers = { onRemove: (site: string) => void; onAdd: () => void; onBack?: () => void };

/** Sites page values: the auto-scan list and the refusal text of the last "Add this site" (null when none). */
interface SitesProps {
  sites: string[];
  error: string | null;
}

/** Auto-scan sites body: each site with Remove, or the empty line, then Add this site and Back. */
function SettingsSitesView({ props, handlers }: { props: SitesProps; handlers: SitesHandlers }): JSX.Element {
  return (
    <section class="settings-sites">
      <h2>{S_TITLE}</h2>
      <p class="note">{S_NOTE}</p>
      <wa-button type="button" class="btn add-site" onClick={() => handlers.onAdd()}>
        {S_ADD}
      </wa-button>
      {props.error === null ? null : <p class="error" role="alert">{props.error}</p>}
      {props.sites.length === 0 ? (
        <p class="empty">{S_EMPTY}</p>
      ) : (
        <ul>
          {props.sites.map((site) => (
            <li key={site} class="site-row">
              <span class="site">{site}</span>
              <wa-button type="button" class="btn remove-site" onClick={() => handlers.onRemove(site)}>
                {S_REMOVE}
              </wa-button>
            </li>
          ))}
        </ul>
      )}
      <BackButton label={S_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Auto-scan sites: each site with Remove; "No sites yet." when the list is empty. */
export function renderSettingsSites(props: SitesProps, handlers: SitesHandlers): HTMLElement {
  return mountPreact(SettingsSitesView, { props, handlers });
}

/** Hours between joke messages offered on the jokes page; the chosen one shows as pressed. */
const JOKE_INTERVAL_CHOICES = [1, 2, 4, 8, 12, 24] as const;

/** Values of the jokes page: the switch, the interval in hours and the source. */
interface JokesProps {
  enabled: boolean;
  intervalHours: number;
  source: string;
}

type JokesHandlers = { onToggle: (enabled: boolean) => void; onInterval: (hours: number) => void; onBack?: () => void };

/** Jokes settings body: the Show jokes switch, the frequency with its presets, the source and Back. */
function SettingsJokesView({ props, handlers }: { props: JokesProps; handlers: JokesHandlers }): JSX.Element {
  const box = useRef<WaControl>(null);
  return (
    <section class="settings-jokes">
      <h2>{J_TITLE}</h2>
      <label class="show-jokes">
        <wa-switch ref={box} checked={props.enabled} onChange={() => handlers.onToggle(box.current?.checked ?? false)} />
        <span>{J_SHOW}</span>
      </label>
      <p class="frequency">{`${J_ONCE} ${props.intervalHours} ${TEXT_JOKE_INTERVAL_UNIT}`}</p>
      {JOKE_INTERVAL_CHOICES.map((hours) => (
        <wa-button
          key={hours}
          type="button"
          class={`btn interval-${hours}`}
          aria-pressed={props.intervalHours === hours}
          onClick={() => handlers.onInterval(hours)}
        >
          {`${hours}`}
        </wa-button>
      ))}
      <p class="source">{`${J_SOURCE}: ${props.source}`}</p>
      <p class="note">{J_NOTE}</p>
      <BackButton label={J_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Jokes settings: the Show jokes switch, the frequency with its presets and the source. */
export function renderSettingsJokes(props: JokesProps, handlers: JokesHandlers): HTMLElement {
  return mountPreact(SettingsJokesView, { props, handlers });
}

/** Theme choices of the appearance page. */
export type ThemeChoice = "light" | "dark" | "system";

type AppearanceHandlers = { onTheme: (theme: ThemeChoice) => void; onBack?: () => void };

/** Appearance settings body: Light, Dark and System, the chosen theme pressed, then Back. */
function SettingsAppearanceView({ props, handlers }: { props: { theme: ThemeChoice }; handlers: AppearanceHandlers }): JSX.Element {
  const choices: [ThemeChoice, string][] = [
    ["light", A_LIGHT],
    ["dark", A_DARK],
    ["system", A_SYSTEM],
  ];
  return (
    <section class="settings-appearance">
      <h2>{A_TITLE}</h2>
      <p class="theme-label">{A_THEME}</p>
      {choices.map(([theme, text]) => (
        <wa-button
          key={theme}
          type="button"
          class={`btn theme-${theme}`}
          aria-pressed={props.theme === theme}
          onClick={() => handlers.onTheme(theme)}
        >
          {text}
        </wa-button>
      ))}
      <BackButton label={A_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Appearance settings: Light, Dark and System; the chosen theme shows as pressed. */
export function renderSettingsAppearance(props: { theme: ThemeChoice }, handlers: AppearanceHandlers): HTMLElement {
  return mountPreact(SettingsAppearanceView, { props, handlers });
}

/** Props of the allowed sources: the Tier 1 and Tier 2 domains. */
interface AllowlistProps {
  tier1: string[];
  tier2: string[];
}

type AllowlistHandlers = {
  onAdd: (domain: string) => void;
  onPromote: (domain: string) => void;
  onRemove: (domain: string) => void;
  onBack?: () => void;
};

/** One tier of domains; Tier 2 rows offer Make Tier 1, and every row offers Remove. */
function DomainList({
  domains,
  promotable,
  handlers,
}: {
  domains: string[];
  promotable: boolean;
  handlers: { onPromote: (domain: string) => void; onRemove: (domain: string) => void };
}): JSX.Element {
  return (
    <ul>
      {domains.map((domain) => (
        <li key={domain} class="domain-row">
          <span class="domain">{domain}</span>
          {promotable && (
            <wa-button type="button" class="btn make-tier1" onClick={() => handlers.onPromote(domain)}>
              {MAKE_TIER1}
            </wa-button>
          )}
          <wa-button type="button" class="btn remove-domain" onClick={() => handlers.onRemove(domain)}>
            {L_REMOVE}
          </wa-button>
        </li>
      ))}
    </ul>
  );
}

/** Allowed sources body: both tiers with their notes, the add-domain form, the free-to-read note and Back. */
function SettingsAllowlistView({ props, handlers }: { props: AllowlistProps; handlers: AllowlistHandlers }): JSX.Element {
  const input = useRef<WaInput>(null);
  const addDomain = (event: Event): void => {
    event.preventDefault();
    const domain = (input.current?.value ?? "").trim();
    if (domain === "") return;
    handlers.onAdd(domain);
  };
  return (
    <section class="settings-allowlist">
      <h2>{L_TITLE}</h2>
      <h3>{TIER1}</h3>
      <p class="note">{GENERAL_NOTE}</p>
      <DomainList domains={props.tier1} promotable={false} handlers={handlers} />
      <h3>{TIER2}</h3>
      <DomainList domains={props.tier2} promotable handlers={handlers} />
      <form class="add-domain" onSubmit={addDomain}>
        <wa-input ref={input} type="text" name={SETTINGS_DOMAIN_FIELD_NAME} aria-label={ADD_DOMAIN} />
        <wa-button type="submit" class="btn add-domain-button">
          {ADD_DOMAIN}
        </wa-button>
      </form>
      <p class="note">{START_NOTE}</p>
      <p class="note">{FREE_NOTE}</p>
      <BackButton label={L_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/**
 * Allowed sources: Tier 1 with its general note, Tier 2, an add-domain field (new domains start in
 * Tier 2), Make Tier 1 and Remove per domain, and the free-to-read note.
 */
export function renderSettingsAllowlist(props: AllowlistProps, handlers: AllowlistHandlers): HTMLElement {
  return mountPreact(SettingsAllowlistView, { props, handlers });
}
