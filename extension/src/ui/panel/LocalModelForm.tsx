import { useRef, useState } from "preact/hooks";
import type { JSX, TargetedEvent } from "preact";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  localModelUrl,
  type LocalModelSettings,
  type ProbeResult,
} from "../../localModel";
import { needsUnencryptedWarning as isClearTextHttp } from "../../loopbackHost";
import { mountPreact } from "../jsx/mount";

/**
 * What the local model section shows: the stored settings, the last probe, and the last notice.
 * saved is set by a successful save; the panel draw while it is set shows the stored values. onSave clears it after that draw.
 */
export interface LocalModelView {
  settings: LocalModelSettings;
  probe: ProbeResult | null;
  notice?: string;
  saved?: boolean;
}

/** The section's actions. onSave resolves when the save finished or was refused (the notice says which). */
export interface LocalModelHandlers {
  onSave: (settings: LocalModelSettings) => Promise<void>;
  onCheck: () => Promise<void>;
  /** Asks for access to the typed host; the notice says whether it was granted. */
  onAllow: (host: string) => void;
}

/** Warning under the form: page text sent to a plain http host outside this machine goes in clear text. */
export const UNENCRYPTED_HOST_WARNING =
  "Page text travels in clear text: anyone on the network path can read or change it. Use https for a host on another machine.";

/** True when the settings send page text in clear over a non-loopback host. */
export function needsUnencryptedWarning(settings: LocalModelSettings): boolean {
  return isClearTextHttp(settings.scheme, settings.host);
}

/** Answer line for the last probe: yes with the model name, no with its fixed error text, or not checked. */
export function localModelStatusText(probe: ProbeResult | null): string {
  if (probe === null) return "Not checked yet.";
  return probe.ok ? `Answers: yes (model ${probe.model})` : `Answers: no. ${probe.errorText}`;
}

/** Class of the answer line: a failed check gets the error colour (`err`), so it stands out from the ok state. */
export function localModelStatusClass(probe: ProbeResult | null): string {
  if (probe === null) return "local-model-status";
  return probe.ok ? "local-model-status ok" : "local-model-status err";
}

/**
 * Local model section of the Settings tab: address, port, model name, the answer line, a check
 * button, the settings form and the permission button. Each button calls one handler.
 * The inputs stay uncontrolled, so typed values survive a redraw through the panel's input snapshot.
 */
function LocalModelForm({ view, handlers }: { view: LocalModelView | undefined; handlers: LocalModelHandlers }): JSX.Element {
  const settings = view?.settings ?? DEFAULT_LOCAL_MODEL_SETTINGS;
  const hostInput = useRef<HTMLInputElement>(null);
  const typedHost = (): string => hostInput.current?.value.trim() ?? settings.host;
  // The warning follows the typed host, not the stored one, so it shows before the form is saved.
  // Typing sets this state; Preact redraws the warning on the next tick. A panel redraw starts again from the stored host.
  const [warningHost, setWarningHost] = useState(settings.host);

  const onSubmit = (event: TargetedEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const form = event.currentTarget;
    const host = form.querySelector<HTMLInputElement>(".local-model-host-input");
    const port = form.querySelector<HTMLInputElement>(".local-model-port-input");
    const model = form.querySelector<HTMLInputElement>(".local-model-model-input");
    const use = form.querySelector<HTMLInputElement>(".local-model-use-input");
    if (host === null || port === null || model === null || use === null) return;
    void handlers.onSave({
      scheme: settings.scheme,
      host: host.value.trim(),
      port: Number(port.value),
      modelName: model.value.trim(),
      useLocalModel: use.checked,
    });
  };

  return (
    <section class="local-model-settings">
      <h3>Local model server</h3>
      <p class="local-model-address">{`Address: ${localModelUrl(settings, "")}`}</p>
      <p class="local-model-port">{`Port: ${settings.port}`}</p>
      <p class="local-model-name">{`Model: ${settings.modelName === "" ? "none chosen" : settings.modelName}`}</p>
      <p class={localModelStatusClass(view?.probe ?? null)}>{localModelStatusText(view?.probe ?? null)}</p>
      <button type="button" class="btn local-model-check" onClick={() => void handlers.onCheck()}>
        Check model
      </button>
      <div class="local-model-warning-slot">
        {needsUnencryptedWarning({ ...settings, host: warningHost }) && <p class="local-model-warning">{UNENCRYPTED_HOST_WARNING}</p>}
      </div>
      <form class="local-model-form" onSubmit={onSubmit}>
        <label class="local-model-field">
          Host
          <input
            ref={hostInput}
            type="text"
            defaultValue={settings.host}
            aria-label="Host"
            class="local-model-host-input"
            onInput={(event) => setWarningHost(event.currentTarget.value.trim())}
          />
        </label>
        <label class="local-model-field">
          Port number
          <input type="number" defaultValue={String(settings.port)} aria-label="Port number" class="local-model-port-input" />
        </label>
        <label class="local-model-field">
          Model name
          <input type="text" defaultValue={settings.modelName} aria-label="Model name" class="local-model-model-input" />
        </label>
        <label class="local-model-use-field">
          Use my local model
          <input type="checkbox" defaultChecked={settings.useLocalModel} aria-label="Use my local model" class="local-model-use-input" />
        </label>
        <button type="submit" class="btn primary local-model-save">
          Save settings
        </button>
      </form>
      <button type="button" class="btn local-model-allow" onClick={() => handlers.onAllow(typedHost())}>
        Allow access to this host
      </button>
      <p class="local-model-notice">{view?.notice ?? ""}</p>
    </section>
  );
}

/**
 * Local model section of the Settings tab, mounted as a Preact component.
 * sidepanelLocalModel.ts owns the handlers and re-exports this render function and the view types.
 */
export function renderLocalModelSettings(view: LocalModelView | undefined, handlers: LocalModelHandlers): HTMLElement {
  return mountPreact(LocalModelForm, { view, handlers });
}
