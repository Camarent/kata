import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import {
  OFF_INVENTORY_SETTINGS_ALLOWLIST,
  TEXT_SETTINGS_ALLOWLIST,
} from "../strings";
import { BackButton } from "./backButton";

const [
  L_TITLE,
  L_TIER_1,
  L_TIER_2,
  ,
  ,
  ,
  ,
  L_REMOVE,
  FREE_NOTE,
  L_BACK,
] = TEXT_SETTINGS_ALLOWLIST;

const [L_PENDING, L_TRUST] = OFF_INVENTORY_SETTINGS_ALLOWLIST;

/** One trusted source: the id goes back to the handlers; tier 1 or 2 picks the label. */
export type AllowlistTrustedRow = {
  id: number;
  host: string;
  tier: 1 | 2;
};

/** One source the user asked for and has not trusted yet. */
export type AllowlistPendingRow = {
  id: number;
  host: string;
};

/** Rows to draw; `undefined` props draw the empty page. */
export type AllowlistProps = {
  trusted: readonly AllowlistTrustedRow[];
  pending: readonly AllowlistPendingRow[];
};

type AllowlistHandlers = {
  onBack?: () => void;
  onRemove?: (id: number) => void;
  onTrust?: (id: number) => void;
};

function tierLabel(tier: 1 | 2): string {
  return tier === 1 ? L_TIER_1 : L_TIER_2;
}

/** Allowed sources body: the title, the free-to-read note, the rows and Back. Host text is set as text only. */
function SettingsAllowlistView({
  props,
  handlers,
}: {
  props: AllowlistProps | undefined;
  handlers: AllowlistHandlers;
}): JSX.Element {
  const trusted = props?.trusted ?? [];
  const pending = props?.pending ?? [];
  return (
    <section class="settings-allowlist">
      <h2>{L_TITLE}</h2>
      <p class="note">{FREE_NOTE}</p>
      {trusted.length > 0 ? (
        <ul class="allowlist-trusted">
          {trusted.map((row) => (
            <li key={row.id} class="allowlist-row">
              <span class="allowlist-host">{row.host}</span>{" "}
              <span class="allowlist-tier">{tierLabel(row.tier)}</span>{" "}
              <wa-button
                type="button"
                class="btn remove-domain"
                onClick={() => handlers.onRemove?.(row.id)}
              >
                {L_REMOVE}
              </wa-button>
            </li>
          ))}
        </ul>
      ) : null}
      {pending.length > 0 ? (
        <section class="allowlist-pending">
          <h3>{L_PENDING}</h3>
          <ul>
            {pending.map((row) => (
              <li key={row.id} class="allowlist-row">
                <span class="allowlist-host">{row.host}</span>{" "}
                <wa-button
                  type="button"
                  class="btn trust-domain"
                  onClick={() => handlers.onTrust?.(row.id)}
                >
                  {L_TRUST}
                </wa-button>{" "}
                <wa-button
                  type="button"
                  class="btn remove-domain"
                  onClick={() => handlers.onRemove?.(row.id)}
                >
                  {L_REMOVE}
                </wa-button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <BackButton label={L_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Allowed sources page: the rows from props (empty state when none), with the free-to-read note and Back. */
export function renderSettingsAllowlist(
  props: AllowlistProps | undefined,
  handlers: AllowlistHandlers,
): HTMLElement {
  return mountPreact(SettingsAllowlistView, { props, handlers });
}
