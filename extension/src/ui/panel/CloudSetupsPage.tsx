import { useRef, useState } from "preact/hooks";
import type { JSX, TargetedEvent } from "preact";
import type { AddonModelUsage } from "../../coreClientUsage";
import { KIND_DEFAULTS } from "../../cloudSetups";
import type { CloudLevel } from "../../cloudSetups";
import type { EngineOrder } from "../../engineOrder";
import type { CloudKind } from "../../neutral";
import { mountPreact } from "../jsx/mount";
import { TEXT_CLOUD_KEY } from "../strings";
import { TEXT_CLOUD_SETUPS } from "../cloudSetupStrings";
import {
  CloudLevelLists,
  LEVEL_NAMES,
  type CloudLevelListsHandlers,
  type CloudLevelListsView,
} from "./CloudLevelLists";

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

/** The setup form while it is open: a new setup (id null) or the edit of a stored one. */
interface SetupForm {
  id: string | null;
  name: string;
  kind: CloudKind;
  baseUrl: string;
}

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

/** Id of the keep-the-stored-key line; the key field points at it in edit mode. */
const KEY_KEEP_ID = "cloud-setup-key-keep";

/** The add form before anything is typed. */
function blankForm(): SetupForm {
  return {
    id: null,
    name: "",
    kind: "anthropic",
    baseUrl: KIND_DEFAULTS.anthropic.baseUrl,
  };
}

/** One usage line: the model and its add-on input and output tokens today. */
function usageLineText(row: AddonModelUsage): string {
  return `${row.model}: ${row.input_tokens} input, ${row.output_tokens} output tokens`;
}

/** The delete question: names the levels that use the setup, or says none does. */
function deleteQuestionText(levels: readonly CloudLevel[]): string {
  if (levels.length === 0)
    return `${TEXT_CLOUD_SETUPS.deleteAsk} ${TEXT_CLOUD_SETUPS.deleteUnused}`;
  const names = levels.map((level) => LEVEL_NAMES[level]).join(", ");
  return `${TEXT_CLOUD_SETUPS.deleteAsk} ${TEXT_CLOUD_SETUPS.deleteUsedBy} ${names}.`;
}

function CloudSetupsPage({
  view,
  handlers,
}: {
  view: CloudSetupsView;
  handlers: CloudSetupsHandlers;
}): JSX.Element {
  const keyInput = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [form, setForm] = useState<SetupForm | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  /** The typed key leaves the DOM once it is stored; a refused save keeps it for another try. */
  const clearKeyInput = (): void => {
    if (keyInput.current) keyInput.current.value = "";
  };

  const patchForm = (fields: Partial<SetupForm>): void => {
    setForm((current) => (current === null ? null : { ...current, ...fields }));
  };

  const openAdd = (): void => {
    clearKeyInput();
    setForm(blankForm());
  };

  const openEdit = (row: CloudSetupRow): void => {
    clearKeyInput();
    setForm({
      id: row.id,
      name: row.name,
      kind: row.kind,
      baseUrl: row.baseUrl,
    });
  };

  /** Choosing a type fills its default address; the user may then edit it. */
  const onKindChange = (event: TargetedEvent<HTMLSelectElement>): void => {
    const next = KINDS.find(
      (candidate) => candidate === event.currentTarget.value,
    );
    if (next !== undefined)
      patchForm({ kind: next, baseUrl: KIND_DEFAULTS[next].baseUrl });
  };

  const onEngineOrderChange = (
    event: TargetedEvent<HTMLSelectElement>,
  ): void => {
    const next = ENGINE_ORDERS.find(
      (candidate) => candidate === event.currentTarget.value,
    );
    if (next !== undefined) handlers.onEngineOrder(next);
  };

  const onSubmit = (event: TargetedEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (form === null) return;
    const draft: CloudSetupDraft = {
      id: form.id,
      name: form.name,
      kind: form.kind,
      baseUrl: form.baseUrl,
      apiKey: keyInput.current?.value ?? "",
    };
    if (saving.current) return;
    saving.current = true;
    void handlers
      .onSave(draft)
      .then((saved) => {
        if (!saved) return;
        clearKeyInput();
        // A saved new setup leaves a blank add form: the old values would save the same setup twice.
        if (draft.id === null)
          setForm((current) => (current?.id === null ? blankForm() : current));
      })
      .finally(() => {
        saving.current = false;
      });
  };

  const onDeleteConfirm = (id: string): void => {
    setConfirmId(null);
    void handlers.onDelete(id);
  };

  return (
    <section class="cloud-setups">
      <h3>{TEXT_CLOUD_SETUPS.title}</h3>
      <p class="cloud-setups-storage">{TEXT_CLOUD_KEY.storage}</p>
      {view.setups.length === 0 ? (
        <p class="cloud-setups-empty">{TEXT_CLOUD_SETUPS.empty}</p>
      ) : (
        <ul class="cloud-setups-list">
          {view.setups.map((row) => (
            <li key={row.id} class="cloud-setup-row">
              <span class="cloud-setup-row-name">{row.name}</span>{" "}
              <span class="cloud-setup-row-kind">{KIND_LABELS[row.kind]}</span>{" "}
              <span class="cloud-setup-row-address">{row.baseUrl}</span>{" "}
              <span class="cloud-setup-row-key">
                {row.maskedKey === null
                  ? TEXT_CLOUD_SETUPS.rowNoKey
                  : `${TEXT_CLOUD_SETUPS.rowKeyPrefix} ${row.maskedKey}`}
              </span>{" "}
              <button
                type="button"
                class="btn cloud-setup-edit"
                onClick={() => openEdit(row)}
              >
                {TEXT_CLOUD_SETUPS.edit}
              </button>{" "}
              <button
                type="button"
                class="btn cloud-setup-delete"
                onClick={() => setConfirmId(row.id)}
              >
                {TEXT_CLOUD_SETUPS.delete}
              </button>
              {confirmId === row.id && (
                <div class="cloud-setup-delete-confirm" role="group">
                  <p>{deleteQuestionText(row.levels)}</p>
                  <button
                    type="button"
                    class="btn cloud-setup-delete-ok"
                    onClick={() => onDeleteConfirm(row.id)}
                  >
                    {TEXT_CLOUD_SETUPS.deleteConfirm}
                  </button>{" "}
                  <button
                    type="button"
                    class="btn cloud-setup-delete-cancel"
                    onClick={() => setConfirmId(null)}
                  >
                    {TEXT_CLOUD_SETUPS.deleteCancel}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {form === null ? (
        <button type="button" class="btn cloud-setup-add" onClick={openAdd}>
          {TEXT_CLOUD_SETUPS.add}
        </button>
      ) : (
        <form class="cloud-setup-form" onSubmit={onSubmit}>
          <h4>
            {form.id === null
              ? TEXT_CLOUD_SETUPS.formAdd
              : TEXT_CLOUD_SETUPS.formEdit}
          </h4>
          <label class="cloud-setup-field">
            {TEXT_CLOUD_SETUPS.nameLabel}
            <input
              type="text"
              value={form.name}
              onInput={(event) =>
                patchForm({ name: event.currentTarget.value })
              }
              class="cloud-setup-name"
            />
          </label>
          <label class="cloud-setup-field">
            {TEXT_CLOUD_SETUPS.typeLabel}
            <select
              value={form.kind}
              onChange={onKindChange}
              class="cloud-setup-kind"
            >
              {KINDS.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {KIND_LABELS[candidate]}
                </option>
              ))}
            </select>
          </label>
          <label class="cloud-setup-field">
            {TEXT_CLOUD_SETUPS.addressLabel}
            <input
              type="url"
              value={form.baseUrl}
              onInput={(event) =>
                patchForm({ baseUrl: event.currentTarget.value })
              }
              class="cloud-setup-base-url"
            />
          </label>
          <label class="cloud-setup-field">
            {TEXT_CLOUD_SETUPS.keyLabel}
            <input
              ref={keyInput}
              type="password"
              autoComplete="off"
              class="cloud-setup-key"
              aria-describedby={form.id === null ? undefined : KEY_KEEP_ID}
            />
          </label>
          {form.id !== null && (
            <p id={KEY_KEEP_ID} class="cloud-setup-key-keep">
              {TEXT_CLOUD_SETUPS.keyKeep}
            </p>
          )}
          <button type="submit" class="btn primary cloud-setup-save">
            {TEXT_CLOUD_SETUPS.save}
          </button>{" "}
          <button
            type="button"
            class="btn cloud-setup-cancel"
            onClick={() => setForm(null)}
          >
            {TEXT_CLOUD_SETUPS.cancel}
          </button>
        </form>
      )}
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
