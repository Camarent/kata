import { useState } from "preact/hooks";
import type { JSX } from "preact";
import type { CloudLevel } from "../../cloudSetups";
import { TEXT_CLOUD_SETUPS } from "../cloudSetupStrings";
import { LEVEL_NAMES } from "./CloudLevelLists";
import { KIND_LABELS } from "./CloudSetupForm";
import type { CloudSetupRow } from "./CloudSetupsPage";

/** The delete question: names the levels that use the setup, or says none does. */
function deleteQuestionText(levels: readonly CloudLevel[]): string {
  if (levels.length === 0)
    return `${TEXT_CLOUD_SETUPS.deleteAsk} ${TEXT_CLOUD_SETUPS.deleteUnused}`;
  const names = levels.map((level) => LEVEL_NAMES[level]).join(", ");
  return `${TEXT_CLOUD_SETUPS.deleteAsk} ${TEXT_CLOUD_SETUPS.deleteUsedBy} ${names}.`;
}

/** The stored setups, each with Edit and a Delete that asks first. */
export function CloudSetupList({
  setups,
  onEdit,
  onDelete,
}: {
  setups: readonly CloudSetupRow[];
  onEdit: (row: CloudSetupRow) => void;
  onDelete: (id: string) => Promise<void>;
}): JSX.Element {
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const onDeleteConfirm = (id: string): void => {
    setConfirmId(null);
    void onDelete(id);
  };

  if (setups.length === 0)
    return <p class="cloud-setups-empty">{TEXT_CLOUD_SETUPS.empty}</p>;

  return (
    <ul class="cloud-setups-list">
      {setups.map((row) => (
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
            onClick={() => onEdit(row)}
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
  );
}
