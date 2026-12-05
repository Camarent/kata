import { useRef } from "preact/hooks";
import type { JSX, TargetedEvent } from "preact";
import type { AddonModelUsage } from "../../coreClientUsage";
import { mountPreact } from "../jsx/mount";
import { TEXT_CLOUD_KEY } from "../strings";

/**
 * What the cloud key page shows: the masked stored key (null when none is stored), today's add-on
 * rows per model, and the last notice. The raw key is never in the view.
 */
export interface CloudKeyView {
  masked: string | null;
  usage: AddonModelUsage[];
  notice: string | null;
}

/** The page's actions. Each one resolves when its work finished; the panel redraws from the view. */
export interface CloudKeyHandlers {
  /** Loads the stored key's mask and today's usage, then opens the page. */
  onOpen: () => Promise<void>;
  /** Saves the typed key; the notice says whether it was saved or refused. */
  onSave: (apiKey: string) => Promise<void>;
  onTest: () => Promise<void>;
  onClear: () => Promise<void>;
  onBack: () => void;
}

/** One usage line: the model and its add-on input and output tokens today. */
export function usageLineText(row: AddonModelUsage): string {
  return `${row.model}: ${row.input_tokens} input, ${row.output_tokens} output tokens`;
}

function CloudKeyForm({ view, handlers }: { view: CloudKeyView; handlers: CloudKeyHandlers }): JSX.Element {
  const keyInput = useRef<HTMLInputElement>(null);

  const onSubmit = (event: TargetedEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void handlers.onSave(keyInput.current?.value ?? "");
  };

  return (
    <section class="cloud-key-settings">
      <h3>{TEXT_CLOUD_KEY.title}</h3>
      <p class="cloud-key-state">{view.masked === null ? TEXT_CLOUD_KEY.none : `${TEXT_CLOUD_KEY.storedAs} ${view.masked}`}</p>
      <form class="cloud-key-form" onSubmit={onSubmit}>
        <label class="cloud-key-field">
          {TEXT_CLOUD_KEY.label}
          <input ref={keyInput} type="password" autoComplete="off" aria-label={TEXT_CLOUD_KEY.label} class="cloud-key-input" />
        </label>
        <button type="submit" class="btn primary cloud-key-save">
          {TEXT_CLOUD_KEY.save}
        </button>
      </form>
      <button type="button" class="btn cloud-key-test" onClick={() => void handlers.onTest()}>
        {TEXT_CLOUD_KEY.test}
      </button>
      <button type="button" class="btn cloud-key-clear" onClick={() => void handlers.onClear()}>
        {TEXT_CLOUD_KEY.clear}
      </button>
      <p class="cloud-key-storage">{TEXT_CLOUD_KEY.storage}</p>
      {view.usage.length > 0 && (
        <section class="cloud-key-usage">
          <h4>{TEXT_CLOUD_KEY.usageTitle}</h4>
          <ul>
            {view.usage.map((row) => (
              <li key={row.model} class="cloud-key-usage-row">
                {usageLineText(row)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <p class="cloud-key-notice">{view.notice ?? ""}</p>
      <button type="button" class="btn cloud-key-back" onClick={() => handlers.onBack()}>
        {TEXT_CLOUD_KEY.back}
      </button>
    </section>
  );
}

/** Cloud key page of the Settings tab, mounted as a Preact component. sidepanelCloudKey.ts owns the handlers. */
export function renderCloudKeySettings(view: CloudKeyView | undefined, handlers: CloudKeyHandlers): HTMLElement {
  return mountPreact(CloudKeyForm, { view: view ?? { masked: null, usage: [], notice: null }, handlers });
}
