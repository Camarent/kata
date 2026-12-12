import type { JSX } from "preact";
import { mountPreact } from "../jsx/mount";
import { TEXT_SETTINGS_ALLOWLIST } from "../strings";
import { BackButton } from "./settingsPages";

const [L_TITLE, , , , , , , , FREE_NOTE, L_BACK] = TEXT_SETTINGS_ALLOWLIST;

type AllowlistHandlers = {
  onBack?: () => void;
};

/** Allowed sources body: the title, the free-to-read note and Back. The page shows its empty state only. */
function SettingsAllowlistView({
  handlers,
}: {
  handlers: AllowlistHandlers;
}): JSX.Element {
  return (
    <section class="settings-allowlist">
      <h2>{L_TITLE}</h2>
      <p class="note">{FREE_NOTE}</p>
      <BackButton label={L_BACK} onBack={handlers.onBack} />
    </section>
  );
}

/** Allowed sources page: the empty state only, with the free-to-read note and Back. */
export function renderSettingsAllowlist(
  _props: undefined,
  handlers: AllowlistHandlers,
): HTMLElement {
  return mountPreact(SettingsAllowlistView, { handlers });
}
