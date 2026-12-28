import { useRef, useState } from "preact/hooks";
import type { JSX, TargetedEvent } from "preact";
import type { AddonModelUsage } from "../../coreClientUsage";
import type { CloudLevel } from "../../cloudSetups";
import type { EngineOrder } from "../../engineOrder";
import type { CloudKind } from "../../neutral";
import { mountPreact } from "../jsx/mount";
import { TEXT_CLOUD_KEY } from "../strings";
import { TEXT_CLOUD_SETUPS } from "../cloudSetupStrings";
import {
  CloudLevelLists,
  type CloudLevelListsHandlers,
  type CloudLevelListsView,
} from "./CloudLevelLists";
import { CloudSetupList } from "./CloudSetupList";
import { CloudSetupEditor, blankForm, type SetupForm } from "./CloudSetupForm";

/** One stored setup as the page shows it. The masked key only: the raw key is never in the view. */
export interface CloudSetupRow {
  id: string;
  name: string;
  kind: CloudKind;
  baseUrl: string;
  /** The masked stored key, or null when none is stored. */
  maskedKey: string | null;
  /** The cloud levels whose list uses this setup; Delete names them before it removes the setup. */
  levels: readonly CloudLevel[];
}

/** What the cloud models page shows: the setups, one answered-by line per stored level, usage, the last notice and the engine state. */
export interface CloudSetupsView {
  setups: readonly CloudSetupRow[];
  /** One line per cloud level with a stored answer, already worded. */
  answeredBy: readonly string[];
  usage: readonly AddonModelUsage[];
  notice: string | null;
  engineOrder: EngineOrder;
  /** The engine status line: the last engine that answered, or the reason none ran. Text only. */
  engineStatus: string;
  /** The Quick and Strong lists under the setups. */
  levelLists: CloudLevelListsView;
}

/** What Save sends: the setup id (null for a new setup), its name, type and address, and the typed key. */
export interface CloudSetupDraft {
  id: string | null;
  name: string;
  kind: CloudKind;
  baseUrl: string;
  apiKey: string;
}

/**
 * The page's actions. The panel redraws from the view after each one. The promises never reject: a handler
 * turns a failure into the view's notice.
 */
export interface CloudSetupsHandlers {
  /** Saves the setup; resolves true when saved, false when refused (the notice says why). */
  onSave: (draft: CloudSetupDraft) => Promise<boolean>;
  onDelete: (id: string) => Promise<void>;
  onEngineOrder: (order: EngineOrder) => void;
  onBack: () => void;
  /** The actions of the Quick and Strong lists. */
  levelLists: CloudLevelListsHandlers;
}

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

function CloudSetupsPage({
  view,
  handlers,
}: {
  view: CloudSetupsView;
  handlers: CloudSetupsHandlers;
}): JSX.Element {
  const [form, setForm] = useState<SetupForm | null>(null);
  // Each open bumps the session, so the form remounts and its key input starts empty.
  const [formSession, setFormSession] = useState(0);
  // Held here, not in the form: an Edit or Add remounts the form, and a pending Save must still block a second one.
  const saving = useRef(false);

  const openForm = (next: SetupForm): void => {
    setFormSession((session) => session + 1);
    setForm(next);
  };

  const openEdit = (row: CloudSetupRow): void => {
    openForm({
      id: row.id,
      name: row.name,
      kind: row.kind,
      baseUrl: row.baseUrl,
    });
  };

  const patchForm = (fields: Partial<SetupForm>): void => {
    setForm((current) => (current === null ? null : { ...current, ...fields }));
  };

  const onFormSaved = (draft: CloudSetupDraft): void => {
    // A saved new setup leaves a blank add form: the old values would save the same setup twice.
    if (draft.id === null)
      setForm((current) => (current?.id === null ? blankForm() : current));
  };

  const onEngineOrderChange = (
    event: TargetedEvent<HTMLSelectElement>,
  ): void => {
    const next = ENGINE_ORDERS.find(
      (candidate) => candidate === event.currentTarget.value,
    );
    if (next !== undefined) handlers.onEngineOrder(next);
  };

  return (
    <section class="cloud-setups">
      <h3>{TEXT_CLOUD_SETUPS.title}</h3>
      <p class="cloud-setups-storage">{TEXT_CLOUD_KEY.storage}</p>
      <CloudSetupList
        setups={view.setups}
        onEdit={openEdit}
        onDelete={handlers.onDelete}
      />
      <CloudSetupEditor
        form={form}
        session={formSession}
        saving={saving}
        onAdd={() => openForm(blankForm())}
        onChange={patchForm}
        onCancel={() => setForm(null)}
        onSave={handlers.onSave}
        onSaved={onFormSaved}
      />
      <p class="cloud-setups-notice" role="status">
        {view.notice ?? ""}
      </p>
      <CloudLevelLists view={view.levelLists} handlers={handlers.levelLists} />
      <label class="cloud-setup-field">
        {TEXT_CLOUD_KEY.engineOrderLabel}
        <select
          value={view.engineOrder}
          onChange={onEngineOrderChange}
          class="cloud-engine-order"
        >
          {ENGINE_ORDERS.map((candidate) => (
            <option key={candidate} value={candidate}>
              {ENGINE_ORDER_LABELS[candidate]}
            </option>
          ))}
        </select>
      </label>
      <p class="cloud-engine-status">{view.engineStatus}</p>
      {view.answeredBy.map((line) => (
        <p key={line} class="answered-by">
          {line}
        </p>
      ))}
      {view.usage.length > 0 && (
        <section class="cloud-usage">
          <h4>{TEXT_CLOUD_KEY.usageTitle}</h4>
          <ul>
            {view.usage.map((row) => (
              <li key={row.model} class="cloud-usage-row">
                {usageLineText(row)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <button
        type="button"
        class="btn cloud-setup-back"
        onClick={() => handlers.onBack()}
      >
        {TEXT_CLOUD_KEY.back}
      </button>
    </section>
  );
}

/** Cloud models page of the Settings tab, mounted as a Preact component. Pass host to redraw into the same element. */
export function renderCloudSetupsPage(
  view: CloudSetupsView,
  handlers: CloudSetupsHandlers,
  host?: HTMLElement,
): HTMLElement {
  return mountPreact(CloudSetupsPage, { view, handlers }, host);
}
