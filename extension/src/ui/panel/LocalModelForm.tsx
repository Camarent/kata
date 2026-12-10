import { useState } from "preact/hooks";
import type { JSX, TargetedEvent } from "preact";
import {
  DEFAULT_LOCAL_MODEL_SETTINGS,
  localModelUrl,
  type LocalModelSettings,
  type ProbeResult,
} from "../../localModel";
import type { ModelFallback } from "../../engineStatus";
import { needsUnencryptedWarning as isClearTextHttp } from "../../loopbackHost";
import { modelForClass, TASK_CLASSES, type ModelTable } from "../../modelLevels";
import { mountPreact } from "../jsx/mount";

/**
 * What the local model section shows: the stored settings, the last probe, the stored model fallback, and the last notice.
 * saved is set by a successful save; the panel draw while it is set shows the stored values. onSave clears it after that draw.
 * fallback is null or absent when the chosen model was found on the server, so no fallback line is shown.
 */
export interface LocalModelView {
  settings: LocalModelSettings;
  probe: ProbeResult | null;
  fallback?: ModelFallback | null;
  notice?: string;
  saved?: boolean;
}

/** The section's actions. onSave resolves when the save finished or was refused (the notice says which). */
export interface LocalModelHandlers {
  onSave: (settings: LocalModelSettings) => Promise<void>;
  onCheck: () => Promise<void>;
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
 * Local model section of the Settings tab: address, port, one model level per task class, the answer
 * line, a check button and the settings form. Save asks for the host permission first (sidepanelLocalModel.ts).
 * The inputs stay uncontrolled, so typed values survive a redraw through the panel's input snapshot.
 */
function LocalModelForm({ view, handlers }: { view: LocalModelView | undefined; handlers: LocalModelHandlers }): JSX.Element {
  const settings = view?.settings ?? DEFAULT_LOCAL_MODEL_SETTINGS;
  // The warning follows the typed host, not the stored one, so it shows before the form is saved.
  // Typing sets this state; Preact redraws the warning on the next tick. A panel redraw starts again from the stored host.
  const [warningHost, setWarningHost] = useState(settings.host);

  const onSubmit = (event: TargetedEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const form = event.currentTarget;
    const host = form.querySelector<HTMLInputElement>(".local-model-host-input");
    const port = form.querySelector<HTMLInputElement>(".local-model-port-input");
    if (host === null || port === null) return;
    const models: ModelTable = {};
    for (const taskClass of TASK_CLASSES) {
      const level = form.querySelector<HTMLInputElement>(`.local-model-level-input[data-task-class="${taskClass}"]`);
      if (level === null) throw new Error(`local model form has no level input for ${taskClass}`);
      models[taskClass] = level.value.trim();
    }
    void handlers.onSave({
      scheme: settings.scheme,
      host: host.value.trim(),
      port: Number(port.value),
      models,
    });
  };

  return (
    <section class="local-model-settings">
      <h3>Local model server</h3>
      <p class="local-model-address">{`Address: ${localModelUrl(settings, "")}`}</p>
      <p class="local-model-port">{`Port: ${settings.port}`}</p>
      <p class={localModelStatusClass(view?.probe ?? null)}>{localModelStatusText(view?.probe ?? null)}</p>
      {view?.fallback && (
        <p class="local-model-fallback">{`Model ${view.fallback.chosen} is not on the server; ${view.fallback.used} is used instead.`}</p>
      )}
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
        {TASK_CLASSES.map((taskClass) => (
          <label class="local-model-field" key={taskClass}>
            {taskClass}
            <input
              type="text"
              defaultValue={modelForClass(settings.models, taskClass)}
              aria-label={`Model level for ${taskClass}`}
              data-task-class={taskClass}
              class="local-model-level-input"
            />
          </label>
        ))}
        <button type="submit" class="btn primary local-model-save">
          Save settings
        </button>
      </form>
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
