import { useRef } from "preact/hooks";
import type { JSX, TargetedEvent } from "preact";
import { KIND_DEFAULTS } from "../../cloudSetups";
import type { CloudKind } from "../../neutral";
import { TEXT_CLOUD_KEY } from "../strings";
import { TEXT_CLOUD_SETUPS } from "../cloudSetupStrings";
import type { CloudSetupDraft } from "./CloudSetupTypes";

/** The setup form while it is open: a new setup (id null) or the edit of a stored one. */
export interface SetupForm {
  id: string | null;
  name: string;
  kind: CloudKind;
  baseUrl: string;
}

/** The add form before anything is typed. */
export function blankForm(): SetupForm {
  return {
    id: null,
    name: "",
    kind: "anthropic",
    baseUrl: KIND_DEFAULTS.anthropic.baseUrl,
  };
}

export const KINDS: readonly CloudKind[] = ["anthropic", "openai"];
export const KIND_LABELS: Readonly<Record<CloudKind, string>> = {
  anthropic: TEXT_CLOUD_KEY.kindAnthropic,
  openai: TEXT_CLOUD_KEY.kindOpenai,
};

/** Id of the keep-the-stored-key line; the key field points at it in edit mode. */
const KEY_KEEP_ID = "cloud-setup-key-keep";

/**
 * The add or edit form. The typed key lives only in its input: it leaves the DOM once a save succeeds, and a
 * refused save keeps it for another try. A second Save while one is pending is ignored.
 */
export function CloudSetupForm({
  form,
  saving,
  onChange,
  onCancel,
  onSave,
  onSaved,
}: {
  form: SetupForm;
  /** Shared with the page: true while a Save is pending, across form openings. */
  saving: { current: boolean };
  onChange: (fields: Partial<SetupForm>) => void;
  onCancel: () => void;
  onSave: (draft: CloudSetupDraft) => Promise<boolean>;
  onSaved: (draft: CloudSetupDraft) => void;
}): JSX.Element {
  const keyInput = useRef<HTMLInputElement>(null);

  const clearKeyInput = (): void => {
    if (keyInput.current) keyInput.current.value = "";
  };

  /** Choosing a type fills its default address; the user may then edit it. */
  const onKindChange = (event: TargetedEvent<HTMLSelectElement>): void => {
    const next = KINDS.find(
      (candidate) => candidate === event.currentTarget.value,
    );
    if (next !== undefined)
      onChange({ kind: next, baseUrl: KIND_DEFAULTS[next].baseUrl });
  };

  const onSubmit = (event: TargetedEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const draft: CloudSetupDraft = {
      id: form.id,
      name: form.name,
      kind: form.kind,
      baseUrl: form.baseUrl,
      apiKey: keyInput.current?.value ?? "",
    };
    if (saving.current) return;
    saving.current = true;
    void onSave(draft)
      .then((saved) => {
        if (!saved) return;
        clearKeyInput();
        onSaved(draft);
      })
      .finally(() => {
        saving.current = false;
      });
  };

  return (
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
          onInput={(event) => onChange({ name: event.currentTarget.value })}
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
          onInput={(event) => onChange({ baseUrl: event.currentTarget.value })}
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
      <button type="button" class="btn cloud-setup-cancel" onClick={onCancel}>
        {TEXT_CLOUD_SETUPS.cancel}
      </button>
    </form>
  );
}

/** The Add button while no form is open, else the form. A new session remounts the form with an empty key. */
export function CloudSetupEditor({
  form,
  session,
  saving,
  onAdd,
  onChange,
  onCancel,
  onSave,
  onSaved,
}: {
  form: SetupForm | null;
  session: number;
  saving: { current: boolean };
  onAdd: () => void;
  onChange: (fields: Partial<SetupForm>) => void;
  onCancel: () => void;
  onSave: (draft: CloudSetupDraft) => Promise<boolean>;
  onSaved: (draft: CloudSetupDraft) => void;
}): JSX.Element {
  if (form === null)
    return (
      <button type="button" class="btn cloud-setup-add" onClick={onAdd}>
        {TEXT_CLOUD_SETUPS.add}
      </button>
    );
  return (
    <CloudSetupForm
      key={session}
      form={form}
      saving={saving}
      onChange={onChange}
      onCancel={onCancel}
      onSave={onSave}
      onSaved={onSaved}
    />
  );
}
