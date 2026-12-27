import { useRef, useState } from "preact/hooks";
import type { JSX, TargetedEvent } from "preact";
import type { AddonModelUsage } from "../../coreClientUsage";
import { KIND_DEFAULTS } from "../../cloudKey";
import type { EngineOrder } from "../../engineOrder";
import type { CloudKind } from "../../neutral";
import { mountPreact } from "../jsx/mount";
import { TEXT_CLOUD_KEY } from "../strings";

/** The provider settings the page shows and saves: the kind, its model and base URL, and the engine order. */
interface CloudKeySettings {
  kind: CloudKind;
  model: string;
  baseUrl: string;
  engineOrder: EngineOrder;
}

/**
 * What the cloud key page shows: the masked stored key (null when none is stored), today's add-on
 * rows per model, the last notice and the settings. The raw key is never in the view.
 */
export interface CloudKeyView {
  masked: string | null;
  usage: AddonModelUsage[];
  notice: string | null;
  settings: CloudKeySettings;
  /** The engine status line the page shows: the last engine that answered, or the reason none ran. Text only. */
  engineStatus: string;
}

/** What Save sends: the typed key with the settings from the form. */
export interface CloudKeyDraft extends CloudKeySettings {
  apiKey: string;
}

/** The page's actions. Each one resolves when its work finished; the panel redraws from the view. */
export interface CloudKeyHandlers {
  /** Loads the stored key's mask, today's usage and the settings, then opens the page. */
  onOpen: () => Promise<void>;
  /** Saves the typed key and the settings; resolves true when saved, false when refused (the notice says why). */
  onSave: (draft: CloudKeyDraft) => Promise<boolean>;
  onTest: () => Promise<void>;
  onClear: () => Promise<void>;
  onBack: () => void;
}

/** The page's view before any key or setting is stored: the anthropic kind with its defaults. */
export const EMPTY_CLOUD_KEY_VIEW: CloudKeyView = {
  masked: null,
  usage: [],
  notice: null,
  settings: {
    kind: "anthropic",
    model: KIND_DEFAULTS.anthropic.model,
    baseUrl: KIND_DEFAULTS.anthropic.baseUrl,
    engineOrder: "auto",
  },
  engineStatus: TEXT_CLOUD_KEY.engineStatusNone,
};

const KINDS: readonly CloudKind[] = ["anthropic", "openai"];
const KIND_LABELS: Readonly<Record<CloudKind, string>> = {
  anthropic: TEXT_CLOUD_KEY.kindAnthropic,
  openai: TEXT_CLOUD_KEY.kindOpenai,
};
const ENGINE_ORDERS: readonly EngineOrder[] = ["auto", "local", "cloud"];
const ENGINE_ORDER_LABELS: Readonly<Record<EngineOrder, string>> = {
  auto: TEXT_CLOUD_KEY.engineAuto,
  local: TEXT_CLOUD_KEY.engineLocalFirst,
  cloud: TEXT_CLOUD_KEY.engineCloudFirst,
};

/** One usage line: the model and its add-on input and output tokens today. */
function usageLineText(row: AddonModelUsage): string {
  return `${row.model}: ${row.input_tokens} input, ${row.output_tokens} output tokens`;
}

function CloudKeyForm({ view, handlers }: { view: CloudKeyView; handlers: CloudKeyHandlers }): JSX.Element {
  const keyInput = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<CloudKind>(view.settings.kind);
  const [model, setModel] = useState(view.settings.model);
  const [baseUrl, setBaseUrl] = useState(view.settings.baseUrl);
  const [engineOrder, setEngineOrder] = useState<EngineOrder>(view.settings.engineOrder);

  /** Choosing a provider fills its default model and base URL; the user may then edit both. */
  const onKindChange = (event: TargetedEvent<HTMLSelectElement>): void => {
    const next = KINDS.find((candidate) => candidate === event.currentTarget.value) ?? kind;
    setKind(next);
    setModel(KIND_DEFAULTS[next].model);
    setBaseUrl(KIND_DEFAULTS[next].baseUrl);
  };

  const onEngineOrderChange = (event: TargetedEvent<HTMLSelectElement>): void => {
    setEngineOrder(ENGINE_ORDERS.find((candidate) => candidate === event.currentTarget.value) ?? engineOrder);
  };

  /** The typed key leaves the DOM once it is stored; a refused save keeps it for another try. */
  const clearKeyInput = (): void => {
    if (keyInput.current) keyInput.current.value = "";
  };

  const onSubmit = (event: TargetedEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void handlers.onSave({ apiKey: keyInput.current?.value ?? "", kind, model, baseUrl, engineOrder }).then((saved) => {
      if (saved) clearKeyInput();
    });
  };

  const onClearClick = (): void => {
    clearKeyInput();
    void handlers.onClear();
  };

  return (
    <section class="cloud-key-settings">
      <h3>{TEXT_CLOUD_KEY.title}</h3>
      <p class="cloud-key-state">{view.masked === null ? TEXT_CLOUD_KEY.none : `${TEXT_CLOUD_KEY.storedAs} ${view.masked}`}</p>
      <p class="cloud-key-engine-status">{view.engineStatus}</p>
      <form class="cloud-key-form" onSubmit={onSubmit}>
        <label class="cloud-key-field">
          {TEXT_CLOUD_KEY.providerLabel}
          <select value={kind} onChange={onKindChange} class="cloud-key-kind">
            {KINDS.map((candidate) => (
              <option key={candidate} value={candidate}>
                {KIND_LABELS[candidate]}
              </option>
            ))}
          </select>
        </label>
        <label class="cloud-key-field">
          {TEXT_CLOUD_KEY.modelLabel}
          <input type="text" value={model} onInput={(event) => setModel(event.currentTarget.value)} class="cloud-key-model" />
        </label>
        <label class="cloud-key-field">
          {TEXT_CLOUD_KEY.baseUrlLabel}
          <input type="url" value={baseUrl} onInput={(event) => setBaseUrl(event.currentTarget.value)} class="cloud-key-base-url" />
        </label>
        <label class="cloud-key-field">
          {TEXT_CLOUD_KEY.label}
          <input ref={keyInput} type="password" autoComplete="off" aria-label={TEXT_CLOUD_KEY.label} class="cloud-key-input" />
        </label>
        <label class="cloud-key-field">
          {TEXT_CLOUD_KEY.engineOrderLabel}
          <select value={engineOrder} onChange={onEngineOrderChange} class="cloud-key-engine-order">
            {ENGINE_ORDERS.map((candidate) => (
              <option key={candidate} value={candidate}>
                {ENGINE_ORDER_LABELS[candidate]}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" class="btn primary cloud-key-save">
          {TEXT_CLOUD_KEY.save}
        </button>
      </form>
      <button type="button" class="btn cloud-key-test" onClick={() => void handlers.onTest()}>
        {TEXT_CLOUD_KEY.test}
      </button>
      <button type="button" class="btn cloud-key-clear" onClick={onClearClick}>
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
  return mountPreact(CloudKeyForm, { view: view ?? EMPTY_CLOUD_KEY_VIEW, handlers });
}
