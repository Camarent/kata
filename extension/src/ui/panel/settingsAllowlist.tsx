import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import {
  OFF_INVENTORY_QUIZ_SOURCE,
  OFF_INVENTORY_SETTINGS_ALLOWLIST,
  TEXT_SETTINGS_ALLOWLIST,
} from "../strings";
import type { QuizSourceAddState, QuizSourceNotice } from "../../sidepanelState";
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

const [L_ADDRESS, L_ADD, L_HTTPS_ONLY, L_ACCEPTED, L_PENDING_RETRY] = OFF_INVENTORY_QUIZ_SOURCE;

/** Text of a notice; a failed add shows the message it carries. */
function noticeText(notice: QuizSourceNotice): string {
  if (notice.kind === "refused") return L_HTTPS_ONLY;
  if (notice.kind === "accepted") return L_ACCEPTED;
  if (notice.kind === "pending") return L_PENDING_RETRY;
  return notice.text;
}

/** True for an https address that parses; the only kind the add form sends. */
function isHttpsAddress(address: string): boolean {
  try {
    return new URL(address).protocol === "https:";
  } catch {
    return false;
  }
}

/** One trusted source: the id goes back to the handlers; tier 1 or 2 picks the label. */
type AllowlistTrustedRow = {
  id: number;
  host: string;
  tier: 1 | 2;
};

/** One source the user asked for and has not trusted yet. */
type AllowlistPendingRow = {
  id: number;
  host: string;
};

/** Rows to draw; `undefined` props draw the empty page. */
export type AllowlistProps = {
  trusted: readonly AllowlistTrustedRow[];
  pending: readonly AllowlistPendingRow[];
};

/** The add form before the panel has state for it: empty, idle, no notice. */
export const EMPTY_QUIZ_SOURCE_ADD: QuizSourceAddState = { address: "", busy: false, notice: null };

type AllowlistHandlers = {
  onBack?: () => void;
  onRemove?: (id: number) => void;
  onTrust?: (id: number) => void;
  onAddressInput?: (address: string) => void;
  onRefuseAddress?: () => void;
  onAddQuizSource?: (url: string) => void;
};

function tierLabel(tier: 1 | 2): string {
  return tier === 1 ? L_TIER_1 : L_TIER_2;
}

/** Allowed sources body: the title, the free-to-read note, the rows, the add form and Back. Host text is set as text only. */
function SettingsAllowlistView({
  props,
  add,
  handlers,
}: {
  props: AllowlistProps | undefined;
  add: QuizSourceAddState;
  handlers: AllowlistHandlers;
}): JSX.Element {
  const trusted = props?.trusted ?? [];
  const pending = props?.pending ?? [];
  const submit = (): void => {
    if (add.busy) return;
    const url = add.address.trim();
    if (!isHttpsAddress(url)) {
      handlers.onRefuseAddress?.();
      return;
    }
    handlers.onAddQuizSource?.(url);
  };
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
      <div class="allowlist-add">
        <label>
          {L_ADDRESS}{" "}
          <input
            type="text"
            class="quiz-source-address"
            value={add.address}
            onInput={(event) => handlers.onAddressInput?.(event.currentTarget.value)}
          />
        </label>{" "}
        <wa-button type="button" class="btn quiz-source-add" disabled={add.busy} onClick={submit}>
          {L_ADD}
        </wa-button>
        {add.notice !== null ? <p class="quiz-source-notice">{noticeText(add.notice)}</p> : null}
      </div>
      <BackButton label={L_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Allowed sources page: the rows from props (empty state when none) and the add form, which always draws. */
export function renderSettingsAllowlist(
  props: AllowlistProps | undefined,
  add: QuizSourceAddState,
  handlers: AllowlistHandlers,
): HTMLElement {
  return mountPreact(SettingsAllowlistView, { props, add, handlers });
}
