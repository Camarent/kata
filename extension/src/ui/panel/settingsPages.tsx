import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import {
  TEXT_SETTINGS_APPEARANCE,
  JOKE_INTERVAL_OPTIONS,
  JOKE_SOURCE_OPTIONS,
  TEXT_SETTINGS_JOKES,
  TEXT_SETTINGS_SITES,
} from "../strings";

const [S_TITLE, S_NOTE, S_REMOVE, S_BACK, S_EMPTY, S_ADD] = TEXT_SETTINGS_SITES;
// The "2 hours" entry is the default label only; the interval select lists JOKE_INTERVAL_OPTIONS.
const [J_TITLE, J_SHOW, J_ONCE, , J_SOURCE, J_NOTE, J_BACK] =
  TEXT_SETTINGS_JOKES;
const [A_TITLE, A_THEME, A_LIGHT, A_DARK, A_SYSTEM, A_BACK] =
  TEXT_SETTINGS_APPEARANCE;
/** Back button, shown only when the caller gives a handler. */
export function BackButton({
  label,
  onBack,
}: {
  label: string;
  onBack: (() => void) | undefined;
}): JSX.Element | null {
  if (onBack === undefined) return null;
  return (
    <wa-button type="button" class="btn back" onClick={() => onBack()}>
      {label}
    </wa-button>
  );
}

type SitesHandlers = {
  onRemove: (site: string) => void;
  onAdd: () => void;
  onBack?: () => void;
};

/** Sites page values: the auto-scan list and the refusal text of the last "Add this site" (null when none). */
interface SitesProps {
  sites: string[];
  error: string | null;
}

/** Auto-scan sites body: each site with Remove, or the empty line, then Add this site and Back. */
function SettingsSitesView({
  props,
  handlers,
}: {
  props: SitesProps;
  handlers: SitesHandlers;
}): JSX.Element {
  return (
    <section class="settings-sites">
      <h2>{S_TITLE}</h2>
      <p class="note">{S_NOTE}</p>
      <wa-button
        type="button"
        class="btn add-site"
        onClick={() => handlers.onAdd()}
      >
        {S_ADD}
      </wa-button>
      {props.error === null ? null : (
        <p class="error" role="alert">
          {props.error}
        </p>
      )}
      {props.sites.length === 0 ? (
        <p class="empty">{S_EMPTY}</p>
      ) : (
        <ul>
          {props.sites.map((site) => (
            <li key={site} class="site-row">
              <span class="site">{site}</span>
              <wa-button
                type="button"
                class="btn remove-site"
                onClick={() => handlers.onRemove(site)}
              >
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
export function renderSettingsSites(
  props: SitesProps,
  handlers: SitesHandlers,
): HTMLElement {
  return mountPreact(SettingsSitesView, { props, handlers });
}

/** Marker for a joke source the core cannot store yet; the option stays listed but cannot be picked. */
const SOURCE_NEEDS_BACKEND = "needs backend: jokeSource";

/** True when the stored interval is one of the listed choices; an older stored value gets its own option. */
function hasListedInterval(hours: number): boolean {
  return JOKE_INTERVAL_OPTIONS.some((choice) => choice.hours === hours);
}

/** Values of the jokes page: the checkbox and the interval in hours. The core stores no joke source. */
interface JokesProps {
  enabled: boolean;
  intervalHours: number;
}

type JokesHandlers = {
  onToggle: (enabled: boolean) => void;
  onInterval: (hours: number) => void;
  onBack?: () => void;
};

/** Jokes settings body: the Show jokes checkbox, the interval select, the source select and Back. */
function SettingsJokesView({
  props,
  handlers,
}: {
  props: JokesProps;
  handlers: JokesHandlers;
}): JSX.Element {
  return (
    <section class="settings-jokes">
      <h2>{J_TITLE}</h2>
      <label class="show-jokes">
        <input
          type="checkbox"
          checked={props.enabled}
          onChange={(event) => handlers.onToggle(event.currentTarget.checked)}
        />
        <span>{J_SHOW}</span>
      </label>
      <label class="frequency">
        <span>{J_ONCE}</span>
        <select
          class="interval-select"
          value={String(props.intervalHours)}
          onChange={(event) =>
            handlers.onInterval(Number(event.currentTarget.value))
          }
        >
          {JOKE_INTERVAL_OPTIONS.map((choice) => (
            <option key={choice.hours} value={String(choice.hours)}>
              {choice.label}
            </option>
          ))}
          {hasListedInterval(props.intervalHours) ? null : (
            <option value={String(props.intervalHours)}>
              {`${props.intervalHours} hours`}
            </option>
          )}
        </select>
      </label>
      <label class="joke-source">
        <span>{J_SOURCE}</span>
        <select class="source-select" value={JOKE_SOURCE_OPTIONS[0]}>
          <option value={JOKE_SOURCE_OPTIONS[0]}>
            {JOKE_SOURCE_OPTIONS[0]}
          </option>
          <option value={JOKE_SOURCE_OPTIONS[1]} disabled>
            {`${JOKE_SOURCE_OPTIONS[1]} (${SOURCE_NEEDS_BACKEND})`}
          </option>
        </select>
      </label>
      <p class="note">{J_NOTE}</p>
      <BackButton label={J_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Jokes settings: the Show jokes checkbox, the interval select and the source select. */
export function renderSettingsJokes(
  props: JokesProps,
  handlers: JokesHandlers,
): HTMLElement {
  return mountPreact(SettingsJokesView, { props, handlers });
}

/** Theme choices of the appearance page. */
export type ThemeChoice = "light" | "dark" | "system";

type AppearanceHandlers = {
  onTheme: (theme: ThemeChoice) => void;
  onBack?: () => void;
};

/** Appearance settings body: Light, Dark and System, the chosen theme pressed, then Back. */
function SettingsAppearanceView({
  props,
  handlers,
}: {
  props: { theme: ThemeChoice };
  handlers: AppearanceHandlers;
}): JSX.Element {
  const choices: [ThemeChoice, string][] = [
    ["light", A_LIGHT],
    ["dark", A_DARK],
    ["system", A_SYSTEM],
  ];
  return (
    <section class="settings-appearance">
      <h2>{A_TITLE}</h2>
      <p class="theme-label">{A_THEME}</p>
      <div class="seg theme-choices" role="group" aria-label={A_THEME}>
        {choices.map(([theme, text]) => (
          <wa-button
            key={theme}
            type="button"
            class={`btn theme-${theme}`}
            appearance={props.theme === theme ? "filled" : "outlined"}
            aria-pressed={props.theme === theme}
            onClick={() => handlers.onTheme(theme)}
          >
            {text}
          </wa-button>
        ))}
      </div>
      <BackButton label={A_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Appearance settings: Light, Dark and System; the chosen theme shows as pressed. */
export function renderSettingsAppearance(
  props: { theme: ThemeChoice },
  handlers: AppearanceHandlers,
): HTMLElement {
  return mountPreact(SettingsAppearanceView, { props, handlers });
}
